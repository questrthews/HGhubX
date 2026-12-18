import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export class WebSourceGroups {
  constructor(directory) {
    this.file = path.join(directory, "web-source-groups.json");
  }

  read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return { groups: [], assignments: {} };
    }
  }

  update(input, sources) {
    const state = this.read();
    const { action, groupId } = input;
    const group = state.groups.find(item => item.id === groupId);
    switch (action) {
      case "create":
      case "rename": {
        const name = typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
        if (!name || name.length > 32 || ["regular sources", "all sources"].includes(name.toLowerCase()))
          throw Error("Enter a group name of up to 32 characters.");
        if (state.groups.some(item => item.id !== groupId && item.name.toLowerCase() === name.toLowerCase()))
          throw Error("That group name is already used.");
        if (action === "rename") {
          if (!group) throw Error("Source group not found.");
          group.name = name;
        } else {
          if (state.groups.length >= 40) throw Error("Remove a source group before creating another.");
          state.groups.push({ id: randomUUID(), name });
        }
        break;
      }
      case "assign": {
        if (!sources.some(source => source.id === input.sourceId)) throw Error("Source not found.");
        if (groupId !== "" && !group) throw Error("Source group not found.");
        const assignments = new Map(Object.entries(state.assignments));
        if (group) assignments.set(input.sourceId, group.id);
        else assignments.delete(input.sourceId);
        state.assignments = Object.fromEntries(assignments);
        break;
      }
      case "assignMany": {
        // Move several sources at once (the organizer's "move selected" action).
        const ids = Array.isArray(input.sourceIds) ? input.sourceIds.filter(id => typeof id === "string").slice(0, 500) : [];
        if (!ids.length) throw Error("Choose at least one source.");
        if (ids.some(id => !sources.some(source => source.id === id))) throw Error("Source not found.");
        if (groupId !== "" && !group) throw Error("Source group not found.");
        const assignments = new Map(Object.entries(state.assignments));
        for (const id of ids) group ? assignments.set(id, group.id) : assignments.delete(id);
        state.assignments = Object.fromEntries(assignments);
        break;
      }
      case "delete":
        if (!group) throw Error("Source group not found.");
        if (Object.values(state.assignments).includes(group.id))
          throw Error("Move the sources out of this group before deleting it.");
        state.groups = state.groups.filter(item => item.id !== group.id);
        break;
      default:
        throw Error("Unknown source group action.");
    }

    fs.writeFileSync(this.file + ".tmp", JSON.stringify(state));
    fs.renameSync(this.file + ".tmp", this.file);
    return state;
  }
}
