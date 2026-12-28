package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"Meld/internal/clientbuild"
	"Meld/internal/journal"
	"Meld/internal/vmangos"
)

// The Publish window's Go side: where a publish of the open map goes (PublishPlaces), the publish
// history every publish is recorded in (BeginPublish, EndPublish), undoing one (UndoPublish) and the
// list of what Meld has in the game now (InGame). The page runs a publish's steps itself, through the
// bindings that write the client, the world database and the server's map data; what they replace goes
// into the record begun first (internal/vmangos/recording.go).

// PublishPlaces is where a publish goes, and why a place cannot take one.
type PublishPlaces struct {
	// Patch is the client patch's path, and whether it is there yet; ClientError why there is none.
	Patch       string `json:"patch"`
	PatchExists bool   `json:"patchExists"`
	ClientError string `json:"clientError"`
	// Core is the server the open map goes to ("azerothcore", "vmangos" or "cmangos-classic") and Server
	// its name. ServerData is the folder its map data is in, ServerError why it cannot be rebuilt.
	Core        string `json:"core"`
	Server      string `json:"server"`
	ServerData  string `json:"serverData"`
	ServerError string `json:"serverError"`
	// ServerBehind says the client patch holds ground of the map newer than the server's map data of it.
	ServerBehind bool `json:"serverBehind"`
	// Backup is the folder the server's own files go to the first time Meld replaces them ("" for a core
	// without one), and BackedUp whether it is there.
	Backup   string `json:"backup"`
	BackedUp bool   `json:"backedUp"`
	// Database names the world database spawns go to ("acore_world at 127.0.0.1:3306"), DatabaseError why
	// they cannot.
	Database      string `json:"database"`
	DatabaseError string `json:"databaseError"`
	// History is the folder the publish history is kept in.
	History string `json:"history"`
}

// PublishRunning is what must be stopped before a step of a publish, read again every few seconds.
type PublishRunning struct {
	// Game says the game runs, and GameHolds that it holds the client patch open (Windows).
	Game      bool `json:"game"`
	GameHolds bool `json:"gameHolds"`
	World     bool `json:"world"`
	// Busy says the server's map data is being rebuilt.
	Busy bool `json:"busy"`
}

// PublishSummary is a publish as the history lists it.
type PublishSummary struct {
	ID    string    `json:"id"`
	Time  time.Time `json:"time"`
	Title string    `json:"title"`
	// State is "done", "failed", "interrupted" (Meld died in it), "running" or "undone".
	State    string     `json:"state"`
	Error    string     `json:"error"`
	UndoneAt *time.Time `json:"undoneAt,omitempty"`
	// Client, Server and Rows count what it changed in each place.
	Client int `json:"client"`
	Server int `json:"server"`
	Rows   int `json:"rows"`
	// Bytes is what the history keeps of it on disk.
	Bytes int64 `json:"bytes"`
}

// PublishItem is one thing a publish changed.
type PublishItem struct {
	// Place is "client", "server" or "database", Path the file it is in (the patch, or the server's
	// file) or the database's name.
	Place string `json:"place"`
	Path  string `json:"path"`
	// Name is the file's name in the patch or the server's data folder, or the row ("creature guid 5").
	Name string `json:"name"`
	// Action is "add", "change" or "remove".
	Action string `json:"action"`
}

// UndoReport is what an undo did, or what it needs an answer to first.
type UndoReport struct {
	// Undone are the publishes it undid, newest first, none when it needs an answer first.
	Undone []string `json:"undone"`
	// Newer are the publishes that wrote over some of this one and must be undone with it.
	Newer []PublishSummary `json:"newer"`
	// Drift lists what something other than a publish changed since, which the undo would overwrite.
	Drift []string `json:"drift"`
}

// InGameInfo is what Meld has in the game now, with the publish each client file last came from, by the
// file's name in lower case (none for one written before the history was kept, or by an editor's save).
type InGameInfo struct {
	State vmangos.GameState `json:"state"`
	From  map[string]string `json:"from"`
}

// errPublishing is what a second publish or an undo gets while a publish runs.
var errPublishing = errors.New("a publish is running: wait for it to finish")

// publishStore is the publish history: beside the settings, as it is the only way back from a publish
// and a cache may be cleared at any time; the probes' throwaway client has its own.
func (a *App) publishStore() (*journal.Store, error) {
	if a.publishDir != "" {
		return journal.New(a.publishDir), nil
	}
	if a.sandboxed() {
		root, err := sandboxRoot()
		if err != nil {
			return nil, err
		}
		return journal.New(root + "-publishes"), nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	return journal.New(filepath.Join(dir, "Meld", "publishes")), nil
}

// publishCore is the server core a publish goes to: AzerothCore for a 3.3.5a client, else CMaNGOS
// classic while core (Edit › Preferences › Publish and export › Spawn SQL for) picks it, else VMaNGOS.
func (a *App) publishCore(core string) vmangos.Core {
	if dataDir, err := a.clientDataDir(); err == nil && clientbuild.Detect(dataDir).Build == clientbuild.WotLK {
		return vmangos.AzerothCore
	}
	if c := vmangos.ParseCore(core); c == vmangos.CMaNGOSClassic {
		return c
	}
	return vmangos.VMaNGOS
}

// PublishPlaces says where a publish of map mapName (its folder) goes. core is Preferences' Spawn SQL
// for, which picks CMaNGOS classic for a 1.12 client.
func (a *App) PublishPlaces(mapName, core string) PublishPlaces {
	p := PublishPlaces{}
	dataDir, err := a.clientDataDir()
	if err != nil {
		p.ClientError = err.Error()
	} else {
		p.Patch = vmangos.PatchPath(dataDir)
		_, err := os.Stat(p.Patch)
		p.PatchExists = err == nil
		if err := serverlessClient(dataDir); err != nil {
			// A client Meld only reads: a publish has nowhere to go.
			p.ClientError, p.DatabaseError, p.ServerError = err.Error(), err.Error(), err.Error()
			p.Core, p.Server = string(vmangos.VMaNGOS), vmangos.VMaNGOS.Title()
			if s, err := a.publishStore(); err == nil {
				p.History = s.Dir()
			}
			return p
		}
	}
	if s, err := a.publishStore(); err == nil {
		p.History = s.Dir()
	}
	c := a.publishCore(core)
	p.Core, p.Server = string(c), c.Title()
	// The map's data in the server folder data, told by the time of its files.
	behind := func(data string) bool {
		if dataDir == "" || !vmangos.PatchHasMap(dataDir, mapName) {
			return false
		}
		id, ok := vmangos.ClientMapID(dataDir, mapName)
		return ok && !vmangos.MapsNewerThanPatch(data, id, dataDir)
	}
	switch c {
	case vmangos.AzerothCore:
		a.azerothCorePlaces(&p, dataDir, behind)
	case vmangos.CMaNGOSClassic:
		p.DatabaseError = "Meld writes no CMaNGOS database: File › Export › Spawn SQL… makes a file to import"
		if s, err := vmangos.CheckCMaNGOS(a.CmangosPath()); a.CmangosPath() == "" {
			p.ServerError = "no CMaNGOS server folder is set (Edit › Preferences › Folders)"
		} else if err != nil {
			p.ServerError = err.Error()
		} else {
			p.ServerData = s.Data
			p.ServerBehind = behind(s.Data)
		}
	default:
		a.vmangosPlaces(&p, behind)
	}
	return p
}

func (a *App) azerothCorePlaces(p *PublishPlaces, dataDir string, behind func(string) bool) {
	path := a.AzerothcorePath()
	if path == "" {
		p.ServerError = "no AzerothCore server folder is set (Edit › Preferences › Folders)"
		p.DatabaseError = p.ServerError
		return
	}
	s, err := vmangos.CheckAzerothCore(path)
	if err != nil {
		p.ServerError, p.DatabaseError = err.Error(), err.Error()
		return
	}
	p.ServerData = s.Data
	if err := vmangos.CheckAzerothCoreTools(s, filepath.Dir(dataDir)); err != nil {
		p.ServerError = err.Error()
	}
	p.ServerBehind = behind(s.Data)
	p.Backup = vmangos.AzerothCoreBackup(s)
	_, err = os.Stat(p.Backup)
	p.BackedUp = err == nil
	p.Database, err = vmangos.ACWorldName(s)
	if err == nil {
		err = vmangos.ACWorldCheck(s)
	}
	if err != nil {
		p.DatabaseError = err.Error()
	}
}

func (a *App) vmangosPlaces(p *PublishPlaces, behind func(string) bool) {
	server := a.VmangosPath()
	if externalOn() {
		p.ServerError = errExternal.Error()
	} else if server == "" {
		p.ServerError = "no VMaNGOS server folder is set (Edit › Preferences › Folders)"
		p.DatabaseError = p.ServerError
		return
	} else if err := vmangos.CheckServer(server); err != nil {
		p.ServerError, p.DatabaseError = err.Error(), err.Error()
		return
	} else {
		p.ServerData = filepath.Join(server, "data")
		if err := vmangos.CheckServerTools(server); err != nil {
			p.ServerError = err.Error()
		}
		p.ServerBehind = behind(p.ServerData)
	}
	var err error
	if p.Database, err = vmangos.WorldName(server); err != nil {
		p.DatabaseError = err.Error()
	}
}

// PublishRunning says what runs that a publish to the server core picks (as PublishPlaces takes it)
// has to wait for.
func (a *App) PublishRunning(core string) PublishRunning {
	r := PublishRunning{Busy: a.serverBusy.Load(), GameHolds: a.gameRunning()}
	if sess, err := a.gameSession(); err == nil {
		r.Game = sess.GameRunning()
	}
	if a.publishCore(core) == vmangos.AzerothCore || !externalOn() {
		r.World = vmangos.OSRunner{}.Running(vmangos.WorldImage(a.publishCore(core)))
	}
	return r
}

// BeginPublish starts a record of a publish titled title in the publish history, which what the publish
// replaces is kept in until EndPublish. core is as PublishPlaces takes it.
func (a *App) BeginPublish(title, core string) (string, error) {
	a.publishMu.Lock()
	defer a.publishMu.Unlock()
	if a.serverBusy.Load() {
		return "", errServerBusy
	}
	if dataDir, err := a.clientDataDir(); err == nil {
		if err := serverlessClient(dataDir); err != nil {
			return "", err
		}
	}
	if a.publishing != nil {
		// The page that ran it is gone (reloaded), since the window lets one publish run at a time.
		if _, err := a.endPublish("Meld's window closed before the publish ended"); err != nil {
			return "", err
		}
	}
	store, err := a.publishStore()
	if err != nil {
		return "", err
	}
	t, err := store.Begin(title, "")
	if err != nil {
		return "", fmt.Errorf("the publish history cannot be written, so nothing was published: %w", err)
	}
	t.SetWorld(vmangos.WorldImage(a.publishCore(core)))
	a.publishing = t
	vmangos.SetRecording(t)
	return t.ID(), nil
}

// EndPublish ends the record BeginPublish started; failed is why the publish stopped, "" when it went
// through. It returns the publish as the history lists it, without an ID when it changed nothing.
func (a *App) EndPublish(failed string) (PublishSummary, error) {
	a.publishMu.Lock()
	defer a.publishMu.Unlock()
	if a.publishing == nil {
		return PublishSummary{}, nil
	}
	return a.endPublish(failed)
}

// endPublish is EndPublish for a caller holding publishMu with a publish running.
func (a *App) endPublish(failed string) (PublishSummary, error) {
	t := a.publishing
	a.publishing = nil
	vmangos.SetRecording(nil)
	r, err := t.End(failed)
	if err != nil || r.ID == "" {
		return PublishSummary{}, err
	}
	store, err := a.publishStore()
	if err != nil {
		return PublishSummary{}, err
	}
	return summary(store, r, ""), nil
}

// summary is r as the history lists it; running is the ID of the publish running now.
func summary(store *journal.Store, r journal.Record, running string) PublishSummary {
	s := PublishSummary{ID: r.ID, Time: r.Time, Title: r.Title, Error: r.Error, UndoneAt: r.UndoneAt, Client: len(r.Patch), Server: len(serverFiles(r)), Bytes: store.Size(r.ID)}
	for _, set := range r.Rows {
		s.Rows += len(rowItems(set))
	}
	switch {
	case r.UndoneBy != "":
		s.State = "undone"
		s.Bytes += store.Size(r.UndoneBy)
	case r.ID == running:
		s.State = "running"
	case !r.Done:
		s.State = "interrupted"
	case r.Error != "":
		s.State = "failed"
	default:
		s.State = "done"
	}
	return s
}

// PublishHistory lists the publishes, newest first. The undos are not listed by themselves: the publish
// they undid says so.
func (a *App) PublishHistory() ([]PublishSummary, error) {
	store, err := a.publishStore()
	if err != nil {
		return nil, err
	}
	all, err := store.List()
	if err != nil {
		return nil, err
	}
	out := []PublishSummary{}
	for _, r := range all {
		if r.UndoOf == "" {
			out = append(out, summary(store, r, a.publishingID()))
		}
	}
	return out, nil
}

func (a *App) publishingID() string {
	a.publishMu.Lock()
	defer a.publishMu.Unlock()
	return a.publishing.ID()
}

// PublishItems lists what the publish id changed, for its line in the history.
func (a *App) PublishItems(id string) ([]PublishItem, error) {
	store, err := a.publishStore()
	if err != nil {
		return nil, err
	}
	r, err := store.Get(id)
	if err != nil {
		return nil, err
	}
	out := []PublishItem{}
	for _, f := range r.Patch {
		out = append(out, PublishItem{Place: "client", Path: f.Patch, Name: f.Name, Action: fileAction(f.Before, f.After)})
	}
	for _, f := range serverFiles(r) {
		out = append(out, PublishItem{Place: "server", Path: f.Path, Name: filepath.Base(filepath.Dir(f.Path)) + "/" + filepath.Base(f.Path), Action: fileAction(f.Before, f.After)})
	}
	for _, set := range r.Rows {
		for _, it := range rowItems(set) {
			it.Path = r.Database.Name
			out = append(out, it)
		}
	}
	return out, nil
}

// serverFiles are the server's files the publish changed, without the copies of the server's own ones
// Meld keeps beside them (AzerothCoreBackup), which an undo puts back too but which the server never reads.
func serverFiles(r journal.Record) []journal.File {
	return slices.DeleteFunc(slices.Clone(r.Files), func(f journal.File) bool {
		return slices.Contains(strings.Split(filepath.ToSlash(f.Path), "/"), vmangos.ServerBackupDir)
	})
}

func fileAction(before, after string) string {
	switch {
	case before == journal.Absent:
		return "add"
	case after == journal.Absent:
		return "remove"
	}
	return "change"
}

// rowItems are the rows set changed, a changed row once.
func rowItems(set journal.Rows) []PublishItem {
	name := func(row []string) string {
		parts := []string{}
		for i, c := range set.Columns {
			if c.Key && i < len(row) {
				parts = append(parts, c.Name+" "+row[i])
			}
		}
		return set.Table + " " + strings.Join(parts, ", ")
	}
	var out []PublishItem
	at := map[string]int{}
	for _, row := range set.Removed {
		n := name(row)
		at[n] = len(out)
		out = append(out, PublishItem{Place: "database", Name: n, Action: "remove"})
	}
	for _, row := range set.Added {
		n := name(row)
		if i, ok := at[n]; ok {
			out[i].Action = "change"
			continue
		}
		out = append(out, PublishItem{Place: "database", Name: n, Action: "add"})
	}
	return out
}

// undoing runs do with the publish history while nothing else writes the game.
func (a *App) undoing(do func(*journal.Store) error) error {
	a.publishMu.Lock()
	defer a.publishMu.Unlock()
	if a.publishing != nil {
		return errPublishing
	}
	if !a.serverBusy.CompareAndSwap(false, true) {
		return errServerBusy
	}
	defer a.serverBusy.Store(false)
	if a.gameRunning() {
		return errors.New("the game is running and holds the client patch open: close it first")
	}
	store, err := a.publishStore()
	if err != nil {
		return err
	}
	if dataDir, err := a.clientDataDir(); err == nil {
		defer a.emitPending(dataDir)
	}
	return do(store)
}

// UndoPublish puts back what the publish id replaced in the client, on the server and in the world
// database. When newer publishes wrote over some of it, or something else did, it changes nothing and
// says so: newerToo undoes those publishes first, and anyway overwrites the other changes.
func (a *App) UndoPublish(id string, newerToo, anyway bool) (UndoReport, error) {
	rep := UndoReport{Undone: []string{}, Newer: []PublishSummary{}, Drift: []string{}}
	err := a.undoing(func(store *journal.Store) error {
		all, err := store.List()
		if err != nil {
			return err
		}
		chain := vmangos.UndoFirst(all, id)
		if len(chain) > 0 && !newerToo {
			for _, r := range chain {
				rep.Newer = append(rep.Newer, summary(store, r, ""))
			}
			return nil
		}
		r, err := store.Get(id)
		if err != nil {
			return err
		}
		chain = append(chain, r)
		if !anyway {
			// The newest says what is there now; the older ones are covered by it where they overlap.
			for i, c := range chain {
				drift, err := vmangos.UndoDrift(c)
				if err != nil {
					return err
				}
				if i == 0 || !overlapsAny(chain[:i], c) {
					rep.Drift = append(rep.Drift, drift...)
				}
			}
			if len(rep.Drift) > 0 {
				return nil
			}
		}
		for _, c := range chain {
			if _, err := vmangos.UndoPublish(store, c.ID, nil); err != nil {
				return fmt.Errorf("%s: %w", c.Title, err)
			}
			rep.Undone = append(rep.Undone, c.ID)
		}
		return nil
	})
	return rep, err
}

func overlapsAny(list []journal.Record, r journal.Record) bool {
	for _, l := range list {
		if vmangos.Overlap(l, r) {
			return true
		}
	}
	return false
}

// RedoPublish puts back what the undo of the publish id took away. It is refused when something wrote
// over that since: publishing the map again is the way then.
func (a *App) RedoPublish(id string) error {
	return a.undoing(func(store *journal.Store) error {
		r, err := store.Get(id)
		if err != nil {
			return err
		}
		if undo, err := store.Get(r.UndoneBy); err == nil {
			drift, err := vmangos.UndoDrift(undo)
			if err != nil {
				return err
			}
			if len(drift) > 0 {
				return fmt.Errorf("%s changed since the undo, so the publish cannot be put back over it: publish the map again", listed(drift))
			}
		}
		return vmangos.RedoPublish(store, id, nil)
	})
}

// listed is the first of list and how many more there are.
func listed(list []string) string {
	if len(list) == 1 {
		return list[0]
	}
	return list[0] + " and " + strconv.Itoa(len(list)-1) + " more"
}

// ForgetPublish deletes the publish id from the history with everything kept of it: what it wrote stays
// in the game and can no longer be undone.
func (a *App) ForgetPublish(id string) error {
	return a.undoing(func(store *journal.Store) error {
		r, err := store.Get(id)
		if err != nil {
			return err
		}
		if undo, err := store.Get(r.UndoneBy); err == nil {
			if err := store.Delete(undo.ID); err != nil {
				return err
			}
		}
		return store.Delete(id)
	})
}

// InGame reads what Meld has in the game now: the files of its client patch, and for a 3.3.5a client the
// AzerothCore server's maps and tables that are not its own, and the spawns Meld added.
func (a *App) InGame() (InGameInfo, error) {
	info := InGameInfo{From: map[string]string{}}
	dataDir, err := a.clientDataDir()
	if err != nil {
		return info, err
	}
	ac, err := a.publishServer()
	if err != nil {
		return info, err
	}
	info.State = vmangos.ReadGameState(dataDir, ac)
	store, err := a.publishStore()
	if err != nil {
		return info, err
	}
	all, err := store.List()
	if err != nil {
		return info, err
	}
	for _, r := range all {
		if r.UndoneBy != "" || r.UndoOf != "" {
			continue
		}
		for _, f := range r.Patch {
			if key := strings.ToLower(f.Name); info.From[key] == "" {
				info.From[key] = r.ID
			}
		}
	}
	return info, nil
}

// publishServer is the AzerothCore server a 3.3.5a client's publishes go to, nil without one.
func (a *App) publishServer() (*vmangos.AzerothCoreServer, error) {
	if a.sandboxed() {
		return nil, nil
	}
	ac, _, ok, err := a.acWorld()
	if err != nil || !ok {
		return nil, err
	}
	return &ac, nil
}

// TakeOutEverything takes everything of Meld's out of the game: every publish still standing is undone,
// newest first, then what is left from before the history or from the editors' client files goes, as a
// record of its own, so all of it can be put back from the history.
func (a *App) TakeOutEverything() error {
	return a.undoing(func(store *journal.Store) error {
		dataDir, err := a.clientDataDir()
		if err != nil {
			return err
		}
		ac, err := a.publishServer()
		if err != nil {
			return err
		}
		all, err := store.List()
		if err != nil {
			return err
		}
		for _, r := range all {
			if r.UndoneBy != "" || r.UndoOf != "" {
				continue
			}
			if _, err := vmangos.UndoPublish(store, r.ID, nil); err != nil {
				return fmt.Errorf("%s could not be undone: %w", r.Title, err)
			}
		}
		_, err = vmangos.TakeOutRest(store, dataDir, ac, nil)
		return err
	})
}
