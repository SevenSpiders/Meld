package vmangos

import (
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"Meld/internal/journal"
)

// The world database's rows a publish changes, kept so it can be undone. The spawn SQL (sql.go,
// azerothcore.go) and the map rows (templateSQL, ACInstanceSQL) are the only scripts a publish runs, and
// each of their statements names the rows it reaches by a key (a guid, a pool, a map), so the rows are
// selected by those keys before the script runs and again after it, and what differs is what it did
// (changedRows). They are read as SQL literals, so any column a core adds to a table comes back with the
// rest, which building the opposite edits from the editor's own spawns would lose.

// scriptKeys is the column of each table by which the publish scripts' INSERTs name the rows they write.
var scriptKeys = map[string]string{
	"creature": "guid", "creature_addon": "guid", "creature_equip_template": "CreatureID",
	"creature_formations": "memberGUID", "creature_groups": "member_guid", "creature_movement": "id",
	"gameobject": "guid", "gameobject_addon": "guid", "instance_template": "map", "map_template": "entry",
	"pool_creature": "guid", "pool_gameobject": "guid", "pool_pool": "pool_id", "pool_template": "entry",
	"waypoint_data": "id",
}

// serverColumns are the columns a world server fills in by itself at start, by table.
var serverColumns = map[string]map[string]bool{
	// AzerothCore's Calculate.Creature.Zone.Area.Data and Calculate.Gameoject.Zone.Area.Data.
	"creature": {"zoneid": true, "areaid": true}, "gameobject": {"zoneid": true, "areaid": true},
}

// tableRows is a table and the condition that selects the rows a script reaches in it.
type tableRows struct{ table, where string }

var (
	deleteStatement = regexp.MustCompile("^DELETE FROM `?(\\w+)`? WHERE (.+)$")
	updateStatement = regexp.MustCompile("^UPDATE `?(\\w+)`? SET .+ WHERE (.+)$")
	insertStatement = regexp.MustCompile("^(?:INSERT(?: IGNORE)?|REPLACE) INTO `?(\\w+)`? \\(([^)]*)\\) (?:VALUES|SELECT) \\(?(.*)$")
	leadingNumbers  = regexp.MustCompile(`^(-?\d+)(?:, (-?\d+))?`)
)

// reachedRows reads a publish script, a statement a line, and says which rows of which tables it can
// change. A statement it does not know is an error: the script is then not run, rather than run with
// rows it changes left out of the undo.
func reachedRows(script string) ([]tableRows, error) {
	var order []string
	conds := map[string][]string{}
	seen := map[string]bool{}
	add := func(table, cond string) {
		if len(conds[table]) == 0 {
			order = append(order, table)
		}
		if key := table + "\x00" + cond; !seen[key] {
			seen[key] = true
			conds[table] = append(conds[table], cond)
		}
	}
	for _, line := range strings.Split(script, "\n") {
		line = strings.TrimSuffix(strings.TrimSpace(line), ";")
		if line == "" || strings.HasPrefix(line, "--") || strings.HasPrefix(line, "SET @") {
			continue
		}
		if m := deleteStatement.FindStringSubmatch(line); m != nil {
			add(m[1], m[2])
			continue
		}
		if m := updateStatement.FindStringSubmatch(line); m != nil {
			add(m[1], m[2])
			continue
		}
		m := insertStatement.FindStringSubmatch(line)
		if m == nil {
			return nil, fmt.Errorf("the undo does not know the statement %.80q", line)
		}
		key, ok := scriptKeys[m[1]]
		if !ok {
			return nil, fmt.Errorf("the undo does not know the table %s", m[1])
		}
		at := -1
		for i, c := range strings.Split(m[2], ",") {
			if strings.Trim(strings.TrimSpace(c), "`") == key {
				at = i
			}
		}
		n := leadingNumbers.FindStringSubmatch(m[3])
		if at < 0 || at > 1 || n == nil || n[at+1] == "" {
			return nil, fmt.Errorf("the undo cannot tell the row of %.80q", line)
		}
		add(m[1], fmt.Sprintf("`%s` = %s", key, n[at+1]))
	}
	out := make([]tableRows, 0, len(order))
	for _, t := range order {
		out = append(out, tableRows{t, "(" + strings.Join(conds[t], ") OR (") + ")"})
	}
	return out, nil
}

// tableColumns reads the columns of the tables from the database's own schema, in their order, less the
// ones it computes.
func tableColumns(db worldDB, tables []string) (map[string][]journal.Column, error) {
	quoted := make([]string, len(tables))
	for i, t := range tables {
		quoted[i] = sqlQuote(t)
	}
	raw, err := querySQL(db, "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_KEY FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COALESCE(GENERATION_EXPRESSION, '') = '' AND TABLE_NAME IN ("+
		strings.Join(quoted, ", ")+") ORDER BY TABLE_NAME, ORDINAL_POSITION;")
	if err != nil {
		return nil, err
	}
	out := map[string][]journal.Column{}
	for _, line := range strings.Split(string(raw), "\n") {
		f := strings.Split(strings.TrimRight(line, "\r"), "\t")
		if len(f) != 4 {
			continue
		}
		out[f[0]] = append(out[f[0]], journal.Column{Name: f[1], Type: strings.ToLower(f[2]), Key: f[3] == "PRI", Server: serverColumns[strings.ToLower(f[0])][strings.ToLower(f[1])]})
	}
	for _, t := range tables {
		if len(out[t]) == 0 {
			return nil, fmt.Errorf("the world database %s has no table %s", db.name, t)
		}
	}
	return out, nil
}

// literalSQL is an expression giving a column's value as the SQL literal that writes it back exactly:
// a float as the double it is, since a float's own text keeps six digits only.
func literalSQL(c journal.Column) string {
	n := "`" + c.Name + "`"
	switch c.Type {
	case "float", "double":
		return "IFNULL(CAST(" + n + " + 0E0 AS CHAR), 'NULL')"
	case "bit":
		return "IFNULL(CAST(" + n + " + 0 AS CHAR), 'NULL')"
	case "tinyint", "smallint", "mediumint", "int", "integer", "bigint", "decimal", "year":
		return "IFNULL(CAST(" + n + " AS CHAR), 'NULL')"
	case "tinyblob", "blob", "mediumblob", "longblob", "binary", "varbinary":
		return "IF(" + n + " IS NULL, 'NULL', CONCAT('X''', HEX(" + n + "), ''''))"
	}
	return "QUOTE(CONVERT(" + n + " USING utf8mb4))"
}

// rowPart is which columns of a row rowSQL and rowText take.
type rowPart int

const (
	// wholeRow is every column.
	wholeRow rowPart = iota
	// ownColumns leaves the ones the world server fills in empty: whether two rows are the same to a publish.
	ownColumns
	// keyColumns leaves the ones outside the primary key empty (none, in a table without one): whether two
	// rows are of the same thing.
	keyColumns
)

// takes says for each of cols whether part p has it.
func (p rowPart) takes(cols []journal.Column) []bool {
	keyed := false
	for _, c := range cols {
		keyed = keyed || c.Key
	}
	out := make([]bool, len(cols))
	for i, c := range cols {
		switch p {
		case ownColumns:
			out[i] = !c.Server
		case keyColumns:
			out[i] = c.Key || !keyed && !c.Server
		default:
			out[i] = true
		}
	}
	return out
}

// rowSQL is an expression giving part p of a row as its literals, each in hexadecimal, with commas
// between them.
func rowSQL(cols []journal.Column, p rowPart) string {
	parts := make([]string, len(cols))
	for i, take := range p.takes(cols) {
		if parts[i] = "''"; take {
			parts[i] = "HEX(" + literalSQL(cols[i]) + ")"
		}
	}
	return "CONCAT_WS(',', " + strings.Join(parts, ", ") + ")"
}

// rowText is rowSQL's text of a row already read.
func rowText(cols []journal.Column, row []string, p rowPart) string {
	parts := make([]string, len(row))
	for i, take := range p.takes(cols) {
		if take && i < len(row) {
			parts[i] = strings.ToUpper(hex.EncodeToString([]byte(row[i])))
		}
	}
	return strings.Join(parts, ",")
}

// readRows reads the rows of each of sets (its Table, Columns and Where) as SQL literals.
func readRows(db worldDB, sets []journal.Rows) ([][][]string, error) {
	if len(sets) == 0 {
		return nil, nil
	}
	var b strings.Builder
	b.WriteString("SET NAMES utf8mb4;\n")
	for i, s := range sets {
		fmt.Fprintf(&b, "SELECT %d, %s FROM `%s` WHERE %s;\n", i, rowSQL(s.Columns, wholeRow), s.Table, s.Where)
	}
	raw, err := querySQL(db, b.String())
	if err != nil {
		return nil, err
	}
	out := make([][][]string, len(sets))
	for _, line := range strings.Split(string(raw), "\n") {
		n, text, ok := strings.Cut(strings.TrimRight(line, "\r"), "\t")
		if !ok {
			continue
		}
		i, err := strconv.Atoi(n)
		if err != nil || i < 0 || i >= len(sets) {
			return nil, fmt.Errorf("the world database answered %.60q to a read of rows", line)
		}
		fields := strings.Split(text, ",")
		if len(fields) != len(sets[i].Columns) {
			return nil, fmt.Errorf("a row of %s came back with %d of %d columns", sets[i].Table, len(fields), len(sets[i].Columns))
		}
		row := make([]string, len(fields))
		for j, f := range fields {
			v, err := hex.DecodeString(f)
			if err != nil {
				return nil, fmt.Errorf("a row of %s cannot be read: %w", sets[i].Table, err)
			}
			row[j] = string(v)
		}
		out[i] = append(out[i], row)
	}
	return out, nil
}

// changedRows is what a script changed in the tables of before (Whole, each with its rows as they were
// in Removed), whose rows are now after: the rows gone or changed, and the rows new or as changed.
func changedRows(before []journal.Rows, after [][][]string) []journal.Rows {
	var out []journal.Rows
	for i, b := range before {
		d := journal.Rows{Table: b.Table, Columns: b.Columns, Where: b.Where}
		now := map[string]int{}
		for _, r := range after[i] {
			now[strings.Join(r, "\x00")]++
		}
		for _, r := range b.Removed {
			if k := strings.Join(r, "\x00"); now[k] > 0 {
				now[k]--
			} else {
				d.Removed = append(d.Removed, r)
			}
		}
		for _, r := range after[i] {
			if k := strings.Join(r, "\x00"); now[k] > 0 {
				now[k]--
				d.Added = append(d.Added, r)
			}
		}
		if len(d.Removed) > 0 || len(d.Added) > 0 {
			out = append(out, d)
		}
	}
	return out
}

// runKept runs a publish script in the world database db of the server at root, in one transaction as
// runScript does, with the rows it changes kept in the publish being recorded. run is what runs it, nil
// for runScript.
func runKept(core Core, root string, db worldDB, script string, run func() error) error {
	if run == nil {
		run = func() error { return runScript(db, script) }
	}
	t := recording.Load()
	if t == nil {
		return run()
	}
	reached, err := reachedRows(script)
	if err != nil {
		return err
	}
	if len(reached) == 0 {
		return run()
	}
	tables := make([]string, len(reached))
	for i, r := range reached {
		tables[i] = r.table
	}
	cols, err := tableColumns(db, tables)
	if err != nil {
		return err
	}
	sets := make([]journal.Rows, len(reached))
	for i, r := range reached {
		sets[i] = journal.Rows{Table: r.table, Columns: cols[r.table], Where: r.where}
	}
	return keepAround(t, journalDB(core, root, db), db, sets, run)
}

// keepAround runs run, which changes rows of sets (each a Table, its Columns and a Where) only, with what
// it changes kept in t.
func keepAround(t *journal.Tx, name journal.Database, db worldDB, sets []journal.Rows, run func() error) error {
	was, err := readRows(db, sets)
	if err != nil {
		return fmt.Errorf("the rows could not be kept for undo, so nothing was written: %w", err)
	}
	before := make([]journal.Rows, len(sets))
	for i, s := range sets {
		before[i] = journal.Rows{Table: s.Table, Columns: s.Columns, Where: s.Where, Removed: was[i], Whole: true}
	}
	changed, err := t.KeepRows(name, before)
	if err != nil {
		return err
	}
	// Read again after a failure too: a MyISAM table keeps what ran before the statement that failed.
	runErr := run()
	now, err := readRows(db, before)
	if err != nil {
		return errors.Join(runErr, fmt.Errorf("the rows were written, but could not be read again for the publish history: %w", err))
	}
	return errors.Join(runErr, changed(changedRows(before, now)))
}

// journalDB names db as the history keeps it, without its login.
func journalDB(core Core, root string, db worldDB) journal.Database {
	return journal.Database{Core: string(core), Root: root, Host: db.host, Port: db.port, Name: db.name}
}

// deleteChunk and insertChunk are how many rows one statement of undoRowsSQL holds.
const deleteChunk, insertChunk = 200, 100

// undoRowsSQL is the script that takes back what rows say a publish did: whatever has the key of a row it
// put there, took away or changed goes, and the ones it took away or changed come back as they were.
// Foreign keys are off for it, as the tables name each other and end as consistent as they were before
// the publish.
func undoRowsSQL(rows []journal.Rows) string {
	var b strings.Builder
	b.WriteString("SET NAMES utf8mb4;\nSET SESSION sql_mode = 'NO_AUTO_VALUE_ON_ZERO';\nSET SESSION FOREIGN_KEY_CHECKS = 0;\n")
	for i := len(rows) - 1; i >= 0; i-- {
		r := rows[i]
		if r.Whole {
			fmt.Fprintf(&b, "DELETE FROM `%s` WHERE %s;\n", r.Table, r.Where)
		} else {
			keys := rowKeys(r)
			for at := 0; at < len(keys); at += deleteChunk {
				fmt.Fprintf(&b, "DELETE FROM `%s` WHERE (%s) AND %s IN ('%s');\n", r.Table, r.Where, rowSQL(r.Columns, keyColumns), strings.Join(keys[at:min(at+deleteChunk, len(keys))], "', '"))
			}
		}
		names := make([]string, len(r.Columns))
		for j, c := range r.Columns {
			names[j] = "`" + c.Name + "`"
		}
		for at := 0; at < len(r.Removed); at += insertChunk {
			vals := make([]string, 0, insertChunk)
			for _, row := range r.Removed[at:min(at+insertChunk, len(r.Removed))] {
				vals = append(vals, "("+strings.Join(row, ", ")+")")
			}
			fmt.Fprintf(&b, "INSERT INTO `%s` (%s) VALUES\n%s;\n", r.Table, strings.Join(names, ", "), strings.Join(vals, ",\n"))
		}
	}
	return b.String()
}

// rowKeys are the keys (keyColumns) of the rows a publish put there, took away or changed, each once.
func rowKeys(r journal.Rows) []string {
	var out []string
	seen := map[string]bool{}
	for _, list := range [][][]string{r.Added, r.Removed} {
		for _, row := range list {
			if k := rowText(r.Columns, row, keyColumns); !seen[k] {
				seen[k] = true
				out = append(out, k)
			}
		}
	}
	return out
}
