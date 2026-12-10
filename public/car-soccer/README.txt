Car Soccer static bundle

Source: the user's local /Users/akuszewski28/Downloads/car-soccer copy.
The game is a prebuilt, minified application; its original source is not included.

This copy uses PLAY.html as index.html so assets resolve within /car-soccer/.
The main bundle's service-worker preparation is skipped because its original
offline manifest assumes deployment at the domain root and contains hashes for
the unmodified files. The game instead loads its included assets over HTTPS.
Worker URLs and worker asset paths were adjusted for the /car-soccer/ folder.
The two large custom-map JSON files are split into 4 MiB pieces and assembled
by the main bundle when those maps are selected. This keeps each hosted file
below the Site source repository's object limit.

Local arena play is included. Private 1v1 rooms use the same bundled game's
WebRTC multiplayer engine. Grade Analytics supplies room signaling with
Supabase Realtime so both hosted copies can play together. Public room
listing, larger team sizes, and the original game's other server features
remain unavailable on this static host.

Easy Rings is an original beginner course available under Play > Custom maps.
It has 20 progressively harder levels, starting with wide openings and ending
with rings close to early Ice Rings in size. Routes include climbs, sweeps,
S-turns, and weaving. Pass every highlighted ring, then land anywhere on the
numbered CP platform to save a checkpoint. The HUD shows rings passed, saved
checkpoints, run time to hundredths, and the best run on this device. The timer
starts with movement and continues across checkpoint resets. Reload the map
from Play > Custom maps to begin a new run.
The original Ice Rings course remains in the catalog. easy-rings-map.mjs
generates the course; easy-rings-run.mjs supplies its landing trigger and HUD;
patch-car-soccer-maps.mjs integrates both without changing the other maps.
Tests run real landings and respawns with the game's shipped WASM physics.

Typing boost outside text fields opens a personal boost dialog: half usage,
unlimited, or normal. Selection lasts for the current game session and follows
the local player in solo play, custom maps, bot matches, and private rooms.
Multiplayer requests apply only to their sender's human seat. Bots and other
players keep their own settings; room snapshots carry the resulting fuel and
per-car policy without chat messages or room announcements.
patch-car-soccer-boost.mjs checks the embedded physics build before using its
CarState boost ABI. Re-check that ABI when replacing the original game bundle.
