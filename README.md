# 🤖 Aternos 24/7 Hosting Bot

A Minecraft bot that helps keep an Aternos server online 24/7 by automatically joining it using a Mineflayer-based bot. Perfect for SMPs or small multiplayer servers that shut down when no players are online.

---

## ✨ Features
*    **Auto-Connect**: Automatically joins your server.
*    **Infinite Uptime**: Prevents AFK kicks and server shutdowns.
*    **Smart Reconnect**: Automatically reconnects if the internet drops or server restarts.
*    **Render-Ready**: Includes "Self-Ping" to run 24/7 for FREE on Render.com.
*    **Plugin Support**: Compatible with Paper/Spigot/Bukkit (auto-auth included).

---

## 🛠️ Requirements
*   **GitHub Account**
*   **Aternos Server**
*   **Render Account** (for 24/7 hosting)
*   **Common Sense!** 🧠        

---

## 🚀 Setup Guide

We have made setup super easy! Check out the guide below:

[**Detailed Google Doc Guide**](https://docs.google.com/document/d/1Fl0dRzP6O30ehp5-QcaB11IobF8I1JJhKUipzCWiCYA/edit?tab=t.0).

---

## ⚙️ Usage
*   **Start**: Just turn on your Aternos server. The bot will join automatically.
*   **Status**: Visit the Render URL to see a status dashboard.
*   **Chat**: The bot logs chat to the console.

---

## 🎮 Owner Commands
Set your Minecraft username in `settings.json` → `"commands": { "enabled": true, "owner": "YourName" }`. Only that player can command the bot.

| Command | What it does |
|---|---|
| `!come` | Walks to you |
| `!follow` | Follows you |
| `!collect <block> [count]` | Mines nearby blocks, e.g. `!collect oak_log 10` |
| `!craft <item> [count]` | Crafts an item, e.g. `!craft stick 8` (walks to a crafting table within 32 blocks if needed) |
| `!attack` | Fights the nearest hostile mob with its best sword or axe |
| `!guard` | Defends the spot you stand on from hostile mobs within 16 blocks |
| `!sleep` | Walks to a bed within 32 blocks and sleeps (only at night or in a thunderstorm; `!stop` wakes it) |
| `!drop <item> [count]` | Throws items towards you, e.g. `!drop cobblestone 32`; without a count it drops all of that item. `!drop all` empties its inventory |
| `!give <item> [count]` | Walks to you and throws you the items, e.g. `!give oak_log 16`; `!give all` hands over everything |
| `!where` | Says its coordinates and dimension, e.g. "I'm at 120, 64, -35 in the overworld." |
| `!time` | Says the in-game time and day, and whether you can sleep, e.g. "It's 21:30 on day 12 (night, you can sleep)." |
| `!cmd <command>` | Runs any Minecraft command as the bot, e.g. `!cmd time set day`, `!cmd gamemode creative BWBot`, and repeats the server's answer. Most commands need the bot to be OP (`/op BWBot` in the Aternos console) |
| `!weather` | Says whether it's clear, raining or a thunderstorm (when you can sleep) |
| `!health` | Says its health and food, e.g. "Health 18/20, food 15/20." |
| `!help` | Lists all commands in chat |
| `!say <message>` | Says something in chat |
| `!players` | Lists who is online |
| `!goto <x> <z>` or `!goto <x> <y> <z>` | Walks to coordinates |
| `!walk <north/south/east/west> [blocks]` | Walks that many blocks in a direction (default 10, at most 200), e.g. `!walk north 20` |
| `!autowalk [direction]` | Keeps walking straight (the way it faces, or north/south/east/west), jumping over steps, until `!stop`. Stops by itself before lava or a drop of 3+ blocks |
| `!autowalk <biome>` | Walks to the nearest spot in that biome, e.g. `!autowalk desert` (Minecraft biome names, underscores for spaces: `birch_forest`). Searches about 160 blocks around it, otherwise explores straight ahead for up to 2000 blocks |
| `!biome` | Says which biome the bot is in |
| `!autorun [direction]` | Same as `!autowalk`, but sprinting |
| `!sethome` | Saves where the bot stands as its home |
| `!home` | Walks back to the saved home (same dimension only). The home is kept in `home.json`, which Render wipes on each redeploy; for a permanent home add `"home": { "x": 0, "y": 64, "z": 0, "dimension": "overworld" }` to `settings.json` |
| `!equip <item>` | Holds an item, e.g. `!equip diamond_pickaxe` |
| `!eat` | Eats its best safe food now |
| `!armor` | Puts on the best armor it carries |
| `!deposit <item> [count]` / `!deposit all` | Puts items into the nearest chest or barrel within 32 blocks |
| `!withdraw <item> [count]` | Takes items out of the nearest chest or barrel |
| `!fish` | Fishes with a `fishing_rod` in water within 8 blocks until `!stop` |
| `!day` / `!night` | Sets the time (needs the bot to be OP) |
| `!sun` / `!rain` | Sets the weather (needs OP) |
| `!tphere` | Teleports the bot to you (needs OP) |
| `!help [command]` | Lists all commands, or explains one, e.g. `!help give` |
| `!inv` | Lists its inventory |
| `!stop` | Stops everything and goes back to its normal AFK movement |

*   **From the status page**: set a `COMMAND_PASSWORD` environment variable on Render (service → Environment). The status page then has a "Send a command" box: enter the password and a command such as `!inv`. Replies show under the box (long commands like `!collect` answer in game chat). After 5 wrong passwords the box locks for 15 minutes. Never put the password in `settings.json`: this repo is public.
*   The status page's command box has a button for every command: click one to fill in the command, edit it, and press Send.
*   While it is doing a command, the AFK walking pauses. `!stop` turns it back on.
*   **Auto-eat** (if `combat.auto-eat` is on): eats the most filling safe food when hungry, never rotten flesh or other harmful food.
*   **Fleeing**: at 3 hearts or less with a hostile mob near, it runs away. If it was guarding, it eats, heals to 8 hearts (up to 90 seconds) and goes back to guarding.
*   On cracked (offline-mode) servers anyone can join with your username and command the bot. Install a login plugin such as **AuthMe Reloaded** on the server, register yourself in game, and set an `AUTH_PASSWORD` environment variable on Render: the bot then registers and logs itself in automatically. Never put that password in `settings.json`: this repo is public.

---

## ⚠️ Disclaimer
This project is not affiliated with Aternos, Mojang, or Microsoft. Use at your own risk. Misuse may violate platform terms of service. This bot does not bypass Aternos queue limits; it only keeps the server active once it is online.

---

## ❤️ Credits
*   **Slobos (Discord: sloboscc)** — Original creator & idea. (The GOAT 🐐)
*   **Mr.Juice (Discord: Mr.Juice3046)** — Updates, Guide, & Maintenance.

**License**: MIT License



