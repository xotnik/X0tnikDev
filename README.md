# JELLY BRAWL — Build 0.3

Three.js + Vite + cannon-es physics party brawler.

## Local development

```bash
npm install
npm run dev
```

## Deploy the game client to Vercel

Import the repository into Vercel. Framework preset: **Vite**. Build command: `npm run build`. Output directory: `dist`.

The static client works on Vercel. The WebSocket game relay must run separately on a persistent Node.js host.

## Locations

- City rooftop
- Neon arena
- Moving truck through a scrolling city
- Moving train roof
- Construction crane

The truck and train scenes use a scrolling city/track environment to create the impression of forward travel. The vehicle deck is the playable arena.

## Character rig

The procedural character is built from separate physics bodies for the torso, head, upper arms, forearms, hands, thighs, shins and feet, connected by physics constraints. Arms are posed down beside the body rather than in a T-pose. This is a physics-based procedural rig, not a professionally authored Blender character.

## Online rooms (2–8 players, beta relay)

Deploy the separate `server/` folder as a Node.js service on Render, Railway, Fly.io or another host that supports persistent WebSockets:

```bash
cd server
npm install
npm start
```

Set `VITE_GAME_SERVER_URL=wss://YOUR-SERVER-HOST` in Vercel and redeploy. Players enter the same room code. The current relay synchronizes player transforms; it is not yet server-authoritative physics.

## Blender assets

No `.blend`, `.glb` or texture files were included in the uploaded project. Export a Blender character as **glTF Binary (.glb)** with textures embedded. The GLTF loader hook is present, but a custom Blender mesh still needs to be rig-bound to the physics bodies before it can replace the procedural rig.

## Controls

- Player 1: WASD, Space, E (grab), F (punch)
- Player 2 local: Arrow keys, Numpad 0, Enter (grab), Right Shift (punch)
- Esc: pause


## Build 0.4 — upright characters

- Fixed Cannon damping values. In cannon-es, `angularDamping` is the amount removed per step; values near `0.9` were suppressing almost all angular movement.
- Added an upright PD servo for the torso and gentle alignment motors for head, arms, forearms, legs, shins and feet.
- Connected body parts no longer collide directly with their own joint partner.
- Hits disable the balance motors briefly, preserving knockdowns; the motors then recover the character to its feet.

After downloading this build, replace the repository contents and let Vercel redeploy. Check that the Vercel deployment is based on the new commit, not a cached previous deployment.
