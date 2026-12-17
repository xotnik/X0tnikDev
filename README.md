# JELLY BRAWL

Three.js + Vite + cannon-es physics party brawler.

## Local development

```bash
npm install
npm run dev
```

## Deploy the game client to Vercel

Import this repository into Vercel. Framework preset: **Vite**. Build command: `npm run build`. Output directory: `dist`.

The static client works on Vercel. Vercel is not used as the always-running WebSocket game process.

## Online rooms (2–8 players, beta relay)

Deploy the separate `server/` folder as a Node.js service on Render, Railway, Fly.io or another host that supports persistent WebSockets:

```bash
cd server
npm install
npm start
```

Set the `PORT` environment variable if required. The service exposes `/health` and WebSocket rooms. Then set this Vercel environment variable and redeploy:

`VITE_GAME_SERVER_URL=wss://YOUR-SERVER-HOST`

Players enter the same room code. Leave the room field empty to create a random room code. This first online version relays player transforms and supports up to 8 connections per room. It is **not yet server-authoritative physics**: each browser simulates its own local physics, and remote players are visual replicas. Do not treat it as cheat-resistant competitive multiplayer.

## Blender assets

Export your character from Blender as **glTF Binary (.glb)** with textures embedded (`File → Export → glTF 2.0`, Format: `glTF Binary`). Put it in `public/models/fighter.glb`, then set `VITE_FIGHTER_MODEL=/models/fighter.glb` in Vercel. The current build includes the GLTF loader hook; the procedural ragdoll remains the active physics rig until the Blender mesh is bound to its body bones. No Blender source or texture files were included with the request, so the project does not claim to contain your own Blender textures.

## Controls

- Player 1: WASD, Space, E (grab), F (punch)
- Player 2 local: Arrow keys, Numpad 0, Enter (grab), Right Shift (punch)
- Esc: pause
