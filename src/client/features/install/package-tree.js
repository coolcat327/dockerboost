export function packageTree(folder, paths) {
  const root = new Map();
  for (const path of paths) {
    const parts = path.split('/');
    const filename = parts.pop();
    let directory = root;
    for (const part of parts) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(filename, null);
  }
  const lines = [folder + '/'];
  function append(directory, indent) {
    const entries = [...directory];
    entries.forEach(([name, children], index) => {
      const last = index === entries.length - 1;
      lines.push(indent + (last ? '└── ' : '├── ') + name + (children ? '/' : ''));
      if (children) append(children, indent + (last ? '    ' : '│   '));
    });
  }
  append(root, '');
  return lines.join('\n');
}
