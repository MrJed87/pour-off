# POUR OFF

A blind-pour party game in the browser. Everyone gets the same bottle and no refills. Pour behind a divider, lock in, and the biggest pour takes the round. Empty your bottle too early and you're out of moves.

Modes:

- **1v1**: online, two players, first to 5.
- **Race**: online, 3–5 players; the highest pour each round scores.
- **Elimination**: online, 6–10 players; the lowest pour each round is out.
- **vs. AI**: solo against three bot difficulties.
- **Pass & Play**: two players on one device.

Online rooms can be topped up with bots.

## Running it

Requires Node 22+.

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Vitest)
npm run typecheck
npm run build      # static site in dist/
```

The site is fully static. Pushing to `main` deploys it to GitHub Pages via `.github/workflows/deploy.yml`.

To try online play locally, open the dev server in two tabs. Tabs of the same browser also talk over a `BroadcastChannel`, so this works offline.

## How online play works

There is no game server. Clients talk through public MQTT brokers (EMQX, HiveMQ, Mosquitto) over WebSockets:

- **Every broker at once.** Each client connects to all brokers and publishes to every one it reaches, so two players stay in touch as long as any single broker works for both. Duplicate copies are dropped.
- **Hidden pours (commit–reveal).** When you lock in, your client sends only a SHA-256 commitment to your pour. Pours are revealed after everyone has committed, and each reveal is checked against its commitment. The first commitment per round is binding.
- **Reliability.**
  - Phase messages (commit, reveal, ready, round start/result) are re-sent until the other side has clearly received them.
  - A heartbeat flags a silent opponent or host after 20 seconds.
  - In Party mode, the host resolves a round 8 seconds after asking for reveals; anyone missing pours 0.
- **1v1 is peer-to-peer.** **Party mode is host-authoritative:** the host's tab collects commitments, verifies reveals and resolves rounds.

### Security model (protocol v2)

- **Encryption.** Every message is encrypted with AES-GCM. The key is derived from the room code with PBKDF2, and the MQTT topic is derived the same way. People watching the public brokers see neither room codes nor game data, and can't inject messages without the code.
- **Signatures.** Every message is signed with the sender's per-tab ECDSA P-256 key, and a player's id is a hash of that public key. Players can't impersonate each other, even inside a room.
- **Host pinning.** Invite links carry the host's id in the URL fragment (`#h=…`), so a guest who joins through a link only accepts that host. A guest who types the code instead trusts the first host that answers.
- **Room codes** are 6 characters from a 32-letter alphabet (about 10⁹ combinations). Anyone who learns the code can join, just like a lobby password.
- **Where it runs.** Online play needs WebCrypto, which means HTTPS or `localhost`. Over plain HTTP on a LAN, online modes show an error instead of running unprotected.

Limits worth knowing: the Party host's tab is trusted to resolve rounds honestly, and bots are simulated by the host.

## Project layout

```
src/
  engine/     pure game rules, protocol state machines, transport, crypto
  hooks/      usePourLoop (pour physics), useOnlineRoom (1v1), usePartyRoom (Party)
  components/ screens, HUDs, the canvas table
  styles/     design tokens and app styles
```
