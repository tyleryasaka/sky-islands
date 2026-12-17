# Sky Islands

Do anki ➡️ build and customize sky islands :)

<img width="1600" height="1000" alt="sky_islands_1_sky" src="https://github.com/user-attachments/assets/62ed3e92-31ba-4d42-8183-80a1c4bcf2da" />

<img width="1600" height="1000" alt="sky_islands_2_cottage" src="https://github.com/user-attachments/assets/d69c1506-2add-4a29-907d-06069fca7f9f" />

<img width="1600" height="1000" alt="sky_islands_3_library" src="https://github.com/user-attachments/assets/0a0dd818-b523-4c4c-8b83-a5dbfb577ec7" />

<img width="1600" height="1000" alt="sky_islands_4_animals" src="https://github.com/user-attachments/assets/e1de5b08-d8f3-4c3b-8ac0-480a79aba703" />

<img width="1600" height="1000" alt="sky_islands_5_night" src="https://github.com/user-attachments/assets/458adbc6-d517-4351-b119-c019a60d08d1" />

<img width="1600" height="1000" alt="sky_islands_6_friends" src="https://github.com/user-attachments/assets/b66a5a04-a9e6-4981-9e55-5404667b8415" />

## How it works

- Every answer button press earns 1 timber and 1 stone, in any deck.
- The first answer on a new card also earns 1 sky crystal.
- Your world started empty the day you installed. Past reviews don't count.
- There is one world per Anki profile, saved in this add-on's `user_files` folder.
- Removing anything gives back everything it cost. Raising an island can't be undone.

## Sharing with friends

Each of you does this once:

1. On GitHub, go to Settings → Credentials → Personal access tokens (classic) → Generate a token (classic). Tick the **gist** box and nothing else. Click "Generate Token". Copy the resulting token to your clipboard. This is your personal token, don't share with anyone.
2. In Sky Islands, open Settings (the gear), paste the token and click Save settings. Your world code appears after the first save.
3. Swap world codes. You can add up to 5 friends, and each friend adds your code on their side.

Use **Visit a friend** at the top to look around their skies and step inside their buildings.

Your world is saved to a secret gist a short while after you study, after you build, and when Anki closes. The gist holds your sky's name, buildings, furniture, animals, resources and card counts. The token is stored in Anki's add-on config on your Mac and is never sent to your friends.

## Tuning

Costs, rewards, room sizes, animal limits, pet name suggestions and day/night times live in `web/rules.json`. Both the Python and the game read it, so changing a number there changes it everywhere. Restart Anki after editing.

*Note: this was created using Claude Opus 5.5*
