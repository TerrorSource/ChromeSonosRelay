# ChromeSonosRelay

Cast a Chrome tab's audio to Sonos over your local network. No cloud, no account.

```
Chrome tab ──raw PCM over WebSocket──▶ relay (Docker) ──WAV over HTTP──▶ Sonos
                                        └──UPnP (port 1400): play / stop──▶ Sonos
```

No encoding and no buffering in the relay. The only delay left is the Sonos's own stream buffer, about 1–2 s.

## 1. Run the relay

Portainer: **Stacks → Add stack**, then paste [`docker-compose.yml`](docker-compose.yml). Or from the command line:

```bash
docker compose up -d
```

The relay needs `network_mode: host`. Without it, the relay cannot find the speakers and the Sonos cannot reach the stream.

Check that it works: `http://<host-ip>:8765/speakers` should list your speakers.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8765` | Relay port. Change it if 8765 is already in use on the host |
| `SONOS_IP` | – | IP of any Sonos, if SSDP discovery finds nothing |
| `PUBLIC_HOST` | auto | IP the Sonos uses to reach the relay; only needed without host networking |

## 2. Install the extension

1. Download `ChromeSonosRelay-extension-<version>.zip` from [Releases](../../releases/latest) and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the unzipped `extension` folder.
3. Open the extension, enter `<host-ip>:8765` under **Relay**, click **Save** and allow access.

## 3. Use

Open a tab, click the extension icon, pick a speaker and click **Cast this tab**. The slider and mute button control the speaker (or its group). Click **Stop** to stop the cast; closing the tab also stops it. The icon shows **ON** while a cast runs. If the relay restarts during a cast, the extension reconnects for up to 30 s.

## Notes

- Grouped speakers play together; the relay controls the group coordinator.
- One cast at a time. A new cast replaces the current one.
- Video runs ~1–2 s ahead of the audio.
- The relay has no authentication. Keep it on your LAN.
- Self-test without a Sonos: `node relay/test.js`
