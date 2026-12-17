# Sky Islands

A cozy floating-island builder that grows as you study in Anki.

## Install or upgrade

In Anki, open **Tools → Add-ons → Install from file…**, pick `sky_islands.ankiaddon`, then restart Anki. Open the game from **Tools → Sky Islands**.

Upgrading from version 1 works the same way: install the new file over the old one. Your world, your GitHub token and your friend's code all carry over, and the friend's code moves into the new friends list on its own. You and your friends don't need to upgrade at the same time. An older version can still visit a newer sky; it just won't see inside buildings.

## How it works

- Every answer button press earns 1 timber and 1 stone, in any deck.
- The first answer on a new card also earns 1 sky crystal.
- Your world started empty the day you installed. Past reviews don't count.
- There is one world per Anki profile, saved in this add-on's `user_files` folder.
- Removing anything gives back everything it cost. Raising an island can't be undone.

## Inside buildings

Click a cottage, windmill, stargazer tower or cloud library to step inside. Each room has its own fixed centerpiece, and every building has its own room.

- Pick furniture or rugs from the tray, then click the floor. Press **R** to turn a piece before placing it.
- Sofas, beds and desks take 2 tiles, the dining table takes 4, and the rugs take up to 9.
- Rugs lie flat, so furniture and animals can go on top of them.
- Press Esc or **Step outside** to go back.

## Animals

Pick an animal from the Animals tab, click an open spot, and give it a name. Animals live either outside on an island or inside a room, and wander around on their own. Click one of yours to rename it, move it somewhere else, or let it go (you get back what it cost).

- Up to 4 animals per island, 3 per room, and 5 in the cloud library.
- Each home keeps one free spot per animal, so the game won't let you fill every tile.
- Flowers, garden plots and pet beds count as open ground.
- Removing a building moves its animals outside rather than losing them.

Controls: drag to move around, pinch (or the + and − buttons) to zoom.

## Day and night

The sky follows your Mac's clock: night, dawn, sunrise, day, golden hour, sunset and dusk, blending smoothly into each other. The sun crosses the sky by day and the moon and stars come out at night. After dark the islands dim, lanterns, windows, lamps, fireplaces and crystals glow, and fireflies come out. When you visit a friend you see their sky at your time of day.

The switch times are in `web/rules.json` under `"sky"` → `"times"`. Change them to match sunrise and sunset where you live, or set `"day_night"` to `false` to keep it daytime always.

## Sharing with friends

Each of you does this once:

1. On GitHub, go to Settings → Developer settings → Personal access tokens → Tokens (classic) and generate a token with only the **gist** box ticked.
2. In Sky Islands, open Settings (the gear), paste the token and click Save settings. Your world code appears after the first save.
3. Swap world codes. You can add up to 5 friends, and each friend adds your code on their side.

Use **Visit a friend** at the top to look around their skies and step inside their buildings.

Your world is saved to a secret gist a short while after you study, after you build, and when Anki closes. The gist holds your sky's name, buildings, furniture, animals, resources and card counts. The token is stored in Anki's add-on config on your Mac and is never sent to your friends.

## Tuning

Costs, rewards, room sizes, animal limits, pet name suggestions and day/night times live in `web/rules.json`. Both the Python and the game read it, so changing a number there changes it everywhere. Restart Anki after editing.
