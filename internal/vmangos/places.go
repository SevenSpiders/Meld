package vmangos

import (
	"fmt"
	"path/filepath"
	"strings"

	"Meld/internal/mpq"
)

// Where a publish goes, for the Publish window (app_publish.go), which says it before anything is
// written: these only look.

// WorldImage is the image name of the world server of core c, as Runner.Running takes it.
func WorldImage(c Core) string {
	if c == AzerothCore {
		return acWorldImage
	}
	return "mangosd.exe"
}

// CheckAzerothCoreTools says why the server s cannot rebuild its map data from the client at
// clientRoot, nil when it can.
func CheckAzerothCoreTools(s AzerothCoreServer, clientRoot string) error {
	return acTools(s, clientRoot)
}

// CheckServerTools says why the VMaNGOS server at serverRoot cannot rebuild its map data on this
// machine, nil when it can.
func CheckServerTools(serverRoot string) error {
	return mapsSupported(PublishPlan{ServerRoot: serverRoot, Run: OSRunner{}})
}

// ServerBackupDir is the folder of an AzerothCore server's data that Meld copies the server's own files into
// before it replaces them.
const ServerBackupDir = "meld-backup"

// AzerothCoreBackup is the folder the server's own map data and tables go to the first time Meld
// replaces them.
func AzerothCoreBackup(s AzerothCoreServer) string {
	return filepath.Join(s.Data, acBackupDir)
}

// MapsNewerThanPatch says whether a server's data folder data has map data of map mapID extracted since
// the patch in the client's Data folder dataDir was last written.
func MapsNewerThanPatch(data string, mapID uint32, dataDir string) bool {
	return mapsCurrent(filepath.Join(data, "maps"), mapID, PatchPath(dataDir))
}

// PatchHasMap says whether Meld's patch in the client's Data folder dataDir holds ground of map mapName
// (its folder): a tile or the map's layout, which a server's map data is built from.
func PatchHasMap(dataDir, mapName string) bool {
	a, err := mpq.Open(PatchPath(dataDir))
	if err != nil {
		return false
	}
	defer a.Close()
	names, err := a.ListFile()
	if err != nil {
		return false
	}
	for _, n := range names {
		if g := fileGroup(n); (g == "tile" || g == "wdt") && strings.EqualFold(mapFolder(n), mapName) {
			return true
		}
	}
	return false
}

// title names a world database, "acore_world at 127.0.0.1:3306".
func (d worldDB) title() string { return fmt.Sprintf("%s at %s:%s", d.name, d.host, d.port) }

// ACWorldName names the world database of the server s, from its configuration.
func ACWorldName(s AzerothCoreServer) (string, error) {
	db, err := acWorldDB(s)
	if err != nil {
		return "", err
	}
	return db.title(), nil
}

// WorldName names the world database of the VMaNGOS server at serverRoot, or the external one.
func WorldName(serverRoot string) (string, error) {
	db, err := worldDatabase(serverRoot)
	if err != nil {
		return "", err
	}
	return db.title(), nil
}
