const fs = require('node:fs');
const path = require('node:path');

function createActivityLog(filePath, memoryLimit = 200) {
  const entries = [];

  function persist() {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, `${JSON.stringify(entries.slice(0, memoryLimit), null, 2)}\n`, 'utf8');
    } catch {
      // Activity persistence must never break driver operations.
    }
  }

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(parsed)) entries.splice(0, entries.length, ...parsed);
    } catch {
      // No prior activity is fine.
    }
  }

  load();

  return {
    add(type, message, detail = null, level = 'info') {
      const entry = { id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, at: new Date().toISOString(), type, message, detail, level };
      entries.unshift(entry);
      if (entries.length > memoryLimit) entries.length = memoryLimit;
      persist();
      return entry;
    },
    list() {
      return entries.slice();
    }
  };
}

module.exports = { createActivityLog };
