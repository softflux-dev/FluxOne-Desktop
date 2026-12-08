# Workspace index

- When locating files or folders for debugging or feature work, search the root `workspace-index.json` first. Use its architecture, route, and path entries to find the relevant source. If the index lacks the answer, search the workspace directly.
- Whenever work adds, removes, renames, or moves a project file or folder, update `workspace-index.json` before finishing. Keep file and folder paths, counts, and relevant source references in sync. Verify the updated paths against the workspace.
- Exclude every `node_modules` directory and its contents from the index.
