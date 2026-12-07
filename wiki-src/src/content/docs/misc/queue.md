---
title: The Queue
description: What happens when Osprey is full, restarting or closed, and how the queue decides who gets in.
---

# Overview

Osprey only lets in as many players as it can run smoothly. When the server is full, you wait in a line on the **hub**, a small lobby, and you're let in as space opens up. You don't need to type any commands.

The number of slots isn't fixed. If the server starts to lag, it lets fewer people in, and it opens slots back up gradually once things are running smoothly again.

## Waiting in line

While you wait, a line above your hotbar keeps you updated, about once a second:

| What you see | What it means |
| :--- | :--- |
| `you're #3 in line • about 5 minutes` | Osprey is full. That's your place in line and a rough wait time. |
| `you're next` | You're at the front. You'll go in at the next free slot. |
| `osprey is restarting • #3 in line` | The server is restarting. You'll go in once it's back. |
| `osprey is closed • #3 in line` | Osprey is down for maintenance. The line opens when it's done. |
| `osprey is open • #3 in line` | Maintenance just ended, and the line is letting people in. |
| `move to rejoin the line` | You were moved to the hub for being idle (see below). Move to get back in line. |

You also get a chat message when you arrive, whenever something changes, and every 5 minutes while you wait. The wait time is a rough guess. It says "unknown" if nobody has been let in recently.

**How the line moves**

• **First come, first served.** New arrivals go to the back while anyone is waiting.

• **When the server is busy**, it lets in 2 players every 30 seconds so it doesn't get flooded. When there's plenty of room, everyone waiting goes in at once.

• **Disconnecting doesn't lose your place right away.** You keep it for 60 seconds, so a crash or a quick reconnect doesn't send you to the back.

• **You can't skip the line.** Trying to switch servers to get onto Osprey early is refused.

• **Bans and the whitelist still apply.** If you can't join Osprey, the queue tells you why rather than making you wait.

## Supporter priority

[Patreon supporters](https://www.patreon.com/cw/osprey_build) get **priority in the queue**. It's the only perk, and it never lets anyone in over the player limit. It only changes the order of the line.

• The line lets in 3 supporters, then 1 regular player, and repeats. However many supporters are waiting, a regular player gets in after at most 3 of them.

• To get it, link your Discord in your Crystal. Patreon gives your Discord account the supporter role, and Falcon checks for it every few minutes.

• It goes away on its own if your subscription ends.

## Being idle

When Osprey is full, staying AFK takes up a slot someone else is waiting for.

• If you do nothing for **15 minutes** while the server is full, you get a warning **2 minutes** before you're moved.

• Then you're moved to the hub, and your slot goes to the next person in line.

• Only things you do yourself count as activity: turning, clicking, chatting or using your inventory. Being pushed by water or pistons doesn't.

• On the hub, just move to get back in line. You join at the back.

This only happens while the server is full. When there's room, being idle is fine.

## Restarts and maintenance

• **Restarts and crashes:** everyone online is moved to the hub and held there. When Osprey is back, people are let back in at about 20 a minute.

• **Maintenance:** everyone who arrives waits on the hub. Players already on Osprey stay on. When maintenance ends, the line is let in in the order people arrived.
