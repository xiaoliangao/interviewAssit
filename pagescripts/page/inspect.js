const entry = target();
if (!entry) return {exists: false, features: null};
entry.checked = args.click && canClick(entry.el) ? clickContext(entry.el) : null;
return {exists: true, features: entry.checked?.features ?? null};
