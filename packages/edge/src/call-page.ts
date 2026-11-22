export const CALL_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Jarvis call</title>
<style>
  :root { --bg: #f6f5f2; --fg: #1c1b19; --muted: #6b6862; --accent: #2f6f4f; --danger: #a33a2b; }
  @media (prefers-color-scheme: dark) { :root { --bg: #151514; --fg: #ecebe7; --muted: #9a978f; --accent: #5fb38a; --danger: #e0725f; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: var(--bg); color: var(--fg);
         font: 17px/1.4 -apple-system, system-ui, sans-serif; padding: 16px; }
  main { width: 100%; max-width: 360px; text-align: center; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  p { color: var(--muted); margin: 0 0 32px; min-height: 1.4em; }
  button { width: 100%; padding: 18px; border: 0; border-radius: 14px; font-size: 19px; font-weight: 600;
           color: #fff; background: var(--accent); }
  button.leave { background: var(--danger); }
  button:disabled { opacity: .5; }
</style>
</head>
<body>
<main>
  <h1>Jarvis</h1>
  <p id="status">Tap Join to start the call.</p>
  <button id="action" type="button">Join call</button>
</main>
<script type="module">
  import { Room, RoomEvent, Track } from "https://cdn.jsdelivr.net/npm/livekit-client@2.23.0/dist/livekit-client.esm.mjs";

  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", location.pathname);
  const url = params.get("url");
  const token = params.get("token");
  const status = document.getElementById("status");
  const action = document.getElementById("action");
  const room = new Room();
  let joined = false;

  if (!url || !token) {
    status.textContent = "This link is incomplete. Ask Jarvis for a new call.";
    action.disabled = true;
  }

  room.on(RoomEvent.TrackSubscribed, (track) => {
    if (track.kind === Track.Kind.Audio) document.body.appendChild(track.attach());
  });
  room.on(RoomEvent.ParticipantConnected, () => (status.textContent = "Jarvis joined."));
  room.on(RoomEvent.Disconnected, () => {
    joined = false;
    status.textContent = "Call ended.";
    action.textContent = "Call ended";
    action.disabled = true;
  });

  action.addEventListener("click", async () => {
    if (joined) return room.disconnect();
    action.disabled = true;
    status.textContent = "Connecting…";
    try {
      await room.connect(url, token);
      await room.startAudio();
      await room.localParticipant.setMicrophoneEnabled(true);
      joined = true;
      status.textContent = "Connected. Waiting for Jarvis…";
      action.textContent = "Leave call";
      action.className = "leave";
    } catch (err) {
      status.textContent = "Could not connect: " + (err?.message ?? err) + ". The link may have expired.";
    }
    action.disabled = false;
  });
</script>
</body>
</html>
`;
