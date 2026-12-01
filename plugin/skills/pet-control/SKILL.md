---
name: pet-control
description: Control the Antigravity Desktop Pet and open the visual Pet House side-pane app — import Petdex .zip skins, inspect weekly coding companion reports, or switch speech personas.
---

# Desktop Pet & Pet House Skill

Use the `agy-pet_companion` MCP tools whenever the user asks to open the Pet House panel or interact with their desktop pet:

1. **Open the visual Pet House side-pane (`aux_pane`)**: Call `open_pet_house` (optionally passing `tab`: `"skins"`, `"report"`, or `"persona"`). It opens in the right auxiliary pane where the user can drag-and-drop `.zip` Petdex packs, view weekly charts & achievements, and toggle settings.
2. **Switch speech bubble persona**: Call `pet_switch_persona` with `"kawaii"`, `"geek"`, `"snarky"`, or `"silent"`.
3. **Switch pet skin**: Call `pet_switch_skin` with a valid `petId` returned by `pet_status`.
4. **Trigger animation / window visibility**: Call `pet_set_state` or `pet_window_control` (`"show"`, `"hide"`, `"relaunch"`).
