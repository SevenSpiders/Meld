/** The folders the start dialog (#689) can still ask for. */
export interface FolderGaps {
	client: boolean
	server: boolean
}

/** Which folders are unset, and so whether to ask: not once the user ticked "Don't ask again". */
export function folderGaps(clientPath: string, serverPath: string, dontAsk: boolean): FolderGaps | null {
	if (dontAsk) return null
	const gaps = { client: clientPath.trim() === '', server: serverPath.trim() === '' }
	return gaps.client || gaps.server ? gaps : null
}

/** The 3.3.5a client's build (clientbuild.WotLK). */
export const WOTLK_BUILD = 12340

/** The 4.3.4 client's build (clientbuild.Cata), whose maps Meld reads and does not write. */
export const CATA_BUILD = 15595

/**
 * Whether the client of `build` draws vertex colours on the ground (terrain/vertexColors.ts): 3.3.5a and
 * 4.3.4 do. With no client open (0) they are offered too, for a map that has them.
 */
export const hasVertexColors = (build: number) => build === 0 || build === WOTLK_BUILD || build === CATA_BUILD

/**
 * The server the start dialog asks for with the client of `build`: AzerothCore for a 3.3.5a client, whose
 * maps Meld compiles for that core (#1094), none for a 4.3.4 client, which is only read, VMaNGOS for any other.
 */
export function setupServer(build: number): 'azerothcore' | 'vmangos' | null {
	if (build === CATA_BUILD) return null
	return build === WOTLK_BUILD ? 'azerothcore' : 'vmangos'
}
