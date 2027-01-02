// The Walking View and the Character View take over from each other where they are and go back to the camera before both; another tab's map keeps them on it, with a camera of its own to go back to, and the character is on the map in front even when the top-down view had it wait.
// touches: frontend/src/lib/engine/CameraController.ts, frontend/src/lib/engine/Engine.ts, frontend/src/lib/ui/cameraView.ts
const e = P.e
const { ui, prefs } = await P.state()
const { setCameraView, toggleCameraView } = await P.app('/src/lib/ui/cameraView.ts')
prefs.cameraFollowGround = true
const c = e.controller
const near = (x, z, reach = 3) => Math.hypot(c.target.x - x, c.target.z - z) < reach
const out = {}

const a = e.newDocument(256, 'flat', 0, 'A')
await P.frames(2)
c.setView(60, 0, 60, 0.4, 0.7, 40)
await P.frames(3)
setCameraView('character')
await P.frames(3)
out.characterUnderCamera = near(60, 60)
// Walked off, then on foot from there.
c.setView(150, 0, 90, 0.4, 0.3, 40)
await P.frames(3)
setCameraView('walking')
await P.frames(3)
out.walkGoesOnThere = near(150, 90) && c.walk && !c.character
c.setView(170, c.target.y, 100, 0.4, 0.2, 40)
await P.frames(3)
setCameraView('character')
await P.frames(3)
out.characterGoesOnThere = near(170, 100) && c.character && !c.walk
setCameraView('walking')
await P.frames(3)
toggleCameraView('walking')
await P.frames(3)
out.backToTheFirstCamera = near(60, 60) && c.followGround && !c.walk && !c.character && Math.abs(c.distance - 40) < 1e-6

// Another tab, whose map lies elsewhere.
setCameraView('character')
await P.frames(3)
c.setView(100, 0, 200, 0, 0.3, 40)
await P.frames(3)
const b = e.newDocument(1024, 'flat', 0, 'B')
await P.frames(3)
const mid = b.terrain.worldSize / 2
out.characterOnTheNewMap = near(mid, mid) && Math.hypot(e.avatar.body.x - mid, e.avatar.body.z - mid) < 3
toggleCameraView('character')
await P.frames(3)
out.leavesToTheNewMapsCamera = near(mid, mid) && c.followGround
e.switchDocument(a.id)
await P.frames(3)
out.firstMapAsItWasBefore = near(60, 60)

// Top-down has the character wait; the other tab gets it where that one's camera is.
setCameraView('character')
await P.frames(3)
setCameraView('topDown')
await P.frames(3)
e.switchDocument(b.id)
await P.frames(3)
toggleCameraView('topDown')
await P.frames(3)
out.topDownThenOtherTab = near(mid, mid) && ui.characterView
toggleCameraView('character')
await P.frames(2)
return { ok: Object.values(out).every((v) => v === true), ...out }
