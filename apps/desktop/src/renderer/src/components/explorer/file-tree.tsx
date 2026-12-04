import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FilePlus,
  FileText,
  FolderOpen,
  FolderPlus,
  PencilLine,
  Trash2,
} from "@multica/ui/icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@multica/ui/components/ui/context-menu";
import { compareNodes, type FileSortMode } from "./file-sort";
import { canDropInto, dropDirectory } from "./entry-ops";
import { orderedSelection, rangeSelected, toggleSelected } from "./file-selection";
import { FileTypeIcon } from "./file-type-icon";
import { statusColorClass, statusLetter, type FileStatusDecoration } from "./status-badge";
import type { ExplorerStrings } from "./strings";

type TreeNode = { name: string; path: string; dir: boolean; children: TreeNode[] };

const INDENT_PX = 12;

/** Commands the tree's row menu needs; all path-relative, like every other view. */
export type FileTreeActions = {
  onOpen: (path: string, options?: FileOpenOptions) => void;
  onCopyPath: (path: string) => void;
  onCopyRelativePath: (path: string) => void;
  onShowInFolder: (path: string) => void;
  /**
   * Copy several rows at once, in display order. Separate from `onCopyPath`
   * because the absolute form of a path is resolved by the main process (that
   * is what keeps a copy inside the task directory); a batch is therefore a
   * batch of resolutions, not a string join.
   */
  onCopyPaths?: (paths: string[]) => void;
  /**
   * Create inside `parentDir` ("" is the repository root). The caller owns the
   * prompt and the IPC call; the tree only decides *which* directory the row
   * meant, which is the folder itself or the file's parent.
   */
  onNewEntry?: (parentDir: string, kind: "file" | "directory") => void;
  onRenameEntry?: (path: string) => void;
  onDeleteEntry?: (path: string, isDir: boolean) => void;
  /**
   * Move one entry into a directory — the drop half of drag-and-drop. The
   * refusal rules (no-op, into itself) live in `entry-ops.ts` so they can be
   * tested without a browser drag event.
   */
  onMoveEntry?: (path: string, targetDir: string) => void;
};

/**
 * A single click opens a file the way VS Code does: as a *preview* tab, which
 * italics and is replaced by the next single click. A double click (or a menu
 * command) opens it permanently.
 */
export type FileOpenOptions = { preview?: boolean };

/**
 * Build a nested tree from the flat path list `git ls-files` returns. Paths use
 * POSIX separators on every platform, so splitting on `/` is correct on Windows
 * too.
 *
 * `mode` only decides the order *within* one directory, and directories always
 * come first: see `compareNodes`.
 */
export function buildFileTree(
  files: readonly string[],
  mode: FileSortMode = "name",
): TreeNode[] {
  const roots: TreeNode[] = [];
  const byPath = new Map<string, TreeNode>();

  for (const file of files) {
    if (!file) continue;
    const parts = file.split("/");
    let bucket = roots;
    let current = "";

    for (let index = 0; index < parts.length; index += 1) {
      const name = parts[index];
      if (!name) continue;
      current = current ? `${current}/${name}` : name;
      const isLeaf = index === parts.length - 1;

      let node = byPath.get(current);
      if (!node) {
        node = { name, path: current, dir: !isLeaf, children: [] };
        byPath.set(current, node);
        bucket.push(node);
      }
      if (isLeaf) node.dir = false;
      bucket = node.children;
    }
  }

  const compare = compareNodes(mode);
  const sort = (nodes: TreeNode[]) => {
    nodes.sort(compare);
    for (const node of nodes) if (node.children.length > 0) sort(node.children);
  };
  sort(roots);
  return roots;
}

export function FileTree({
  files,
  selectedPath,
  filter,
  expanded,
  reveal = null,
  sortMode = "name",
  onToggle,
  decorations,
  actions,
  onOpen,
  strings,
}: {
  files: readonly string[];
  selectedPath: string | null;
  /** Space-separated terms; every term must appear in the path. */
  filter: string;
  /**
   * Expanded directories. Controlled by the caller so the panel's
   * collapse-all / expand-all buttons work on a tree that also keeps its own
   * per-directory state across refreshes.
   */
  expanded: ReadonlySet<string>;
  /**
   * Scroll this file into view once per `seq`. The caller has already opened
   * its ancestors and cleared its filter; this only has to find the row.
   */
  reveal?: { path: string; seq: number; auto?: boolean } | null;
  /** Within-directory order; folders always lead. Controlled by the panel. */
  sortMode?: FileSortMode;
  onToggle: (path: string) => void;
  /** Git status per path; changed files get a coloured letter, as in VS Code. */
  decorations?: ReadonlyMap<string, FileStatusDecoration>;
  /** Row context menu; omitted in tests and the visual harness. */
  actions?: FileTreeActions;
  onOpen: (path: string, options?: FileOpenOptions) => void;
  strings: ExplorerStrings;
}) {
  const filtered = useMemo(() => filterFilePaths(files, filter), [files, filter]);
  const tree = useMemo(() => buildFileTree(filtered, sortMode), [filtered, sortMode]);

  // Directories that contain a change, so a collapsed folder still hints at
  // where the work is (VS Code tints the folder name instead of adding a letter).
  const changedDirs = useMemo(() => parentDirectories(decorations?.keys() ?? []), [decorations]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  /** Sequence number of the reveal last scrolled to. */
  const revealedSeq = useRef(0);

  /**
   * The rows currently on screen, in display order.
   *
   * Read from the DOM for the same reason the arrow keys are: the recursive
   * renderer already emits exactly the visible rows, so `querySelectorAll` *is*
   * the ordering, and it stays correct when a folder is collapsed or the filter
   * hides a branch — two things a flattened model would have to be kept in
   * sync with. Range selection and "copy in the order shown" both need it.
   */
  const visibleRows = useCallback((): string[] => {
    const container = containerRef.current;
    if (!container) return [];
    return Array.from(container.querySelectorAll<HTMLElement>("[data-tree-row]"))
      .map((row) => row.dataset.path ?? "")
      .filter(Boolean);
  }, []);

  /**
   * Multi-row selection, kept separately from `selectedPath`.
   *
   * `selectedPath` is "the file the editor has open" — it comes from the tab
   * strip and changes when a tab is clicked. The selection is "the rows the
   * reader has picked" and only this tree changes it. They coincide after a
   * plain click, which is why the row styling falls back to `selectedPath` when
   * nothing has been picked here.
   */
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  /** Last clicked row: the fixed end of a Shift-click range. */
  const anchor = useRef<string | null>(null);

  const onRowClick = useCallback(
    (node: TreeNode, event: ReactMouseEvent) => {
      if (event.shiftKey && anchor.current) {
        // Replace, do not merge, and do not open: dragging a range back and
        // forth has to shrink it, and a Shift-click is about picking rows.
        setSelection(rangeSelected(visibleRows(), anchor.current, node.path));
        return;
      }
      if (event.metaKey || event.ctrlKey) {
        setSelection((previous) => toggleSelected(previous, node.path));
        anchor.current = node.path;
        return;
      }
      setSelection(new Set([node.path]));
      anchor.current = node.path;
      if (node.dir) onToggle(node.path);
      else onOpen(node.path, { preview: true });
    },
    [onOpen, onToggle, visibleRows],
  );

  /** The picked rows, in the order they appear — what a multi-copy emits. */
  const selectedPathsInOrder = useCallback(
    () => orderedSelection(visibleRows(), selection),
    [selection, visibleRows],
  );

  /**
   * Follow the open file.
   *
   * `selectedPath` changes when a *tab* is activated — by a reveal, a history
   * jump, or a click in the tab strip — and the tree is expected to highlight
   * whatever the editor is showing. Without this, picking a few rows and then
   * switching tabs would leave the highlight on rows that are no longer open,
   * and the reader would have no way to tell which is which. It resets the
   * selection to that one file, exactly as VS Code does when a reveal lands.
   */
  useEffect(() => {
    if (!selectedPath) return;
    setSelection(new Set([selectedPath]));
    anchor.current = selectedPath;
  }, [selectedPath]);

  /**
   * Bring a revealed file into view.
   *
   * Re-runs on `expanded` and `tree` as well as on the request itself: the row
   * does not exist until the caller's ancestor expansion has rendered and the
   * file list has arrived, and a reveal that arrives before either must not be
   * dropped. Once it has landed, the sequence number stops further retries.
   */
  useEffect(() => {
    if (!reveal || reveal.seq === revealedSeq.current) return;
    const container = containerRef.current;
    if (!container) return;
    const row = Array.from(
      container.querySelectorAll<HTMLElement>("[data-tree-row]"),
    ).find((candidate) => candidate.dataset.path === reveal.path);
    if (!row) return;
    revealedSeq.current = reveal.seq;
    // Optional call: jsdom has no `scrollIntoView`, and a missing scroll is not
    // worth an exception in a component test.
    row.scrollIntoView?.({ block: "center" });
    // Auto-reveal (the editor switched tabs) only scrolls and selects — focus
    // stays in the editor, exactly as VS Code's `explorer.autoReveal` does.
    if (!reveal.auto) row.focus?.({ preventScroll: true });
  }, [reveal, expanded, tree]);

  /**
   * Arrow-key navigation over the rendered rows.
   *
   * The row order is read out of the DOM rather than from a flattened copy of
   * the tree: the recursive renderer already emits exactly the visible rows in
   * display order, so `querySelectorAll` *is* the ordering and the tree keeps
   * its shape. The alternative — flattening in the model — would have to be
   * kept in sync with `forceOpen` and the per-directory collapse set.
   */
  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const rows = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>("button[data-tree-row]"),
      );
      if (rows.length === 0) return;

      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const index = focused ? rows.indexOf(focused) : -1;

      const focusRow = (target: number) => {
        const row = rows[Math.max(0, Math.min(rows.length - 1, target))];
        row?.focus();
        // Optional call: jsdom (which the component tests run in) does not
        // implement `scrollIntoView`, and a missing scroll is not worth an
        // exception in a test that is only checking focus.
        row?.scrollIntoView?.({ block: "nearest" });
      };

      const focusedRow = index >= 0 ? rows[index] : undefined;

      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          focusRow(index < 0 ? 0 : index + 1);
          return;
        case "ArrowUp":
          event.preventDefault();
          focusRow(index < 0 ? rows.length - 1 : index - 1);
          return;
        case "Home":
          event.preventDefault();
          focusRow(0);
          return;
        case "End":
          event.preventDefault();
          focusRow(rows.length - 1);
          return;
        case "ArrowRight": {
          if (!focusedRow || focusedRow.dataset.dir !== "1") return;
          event.preventDefault();
          // Collapsed opens; already open steps into the first child.
          if (focusedRow.dataset.open === "1") focusRow(index + 1);
          else onToggle(focusedRow.dataset.path ?? "");
          return;
        }
        case "ArrowLeft": {
          if (!focusedRow) return;
          event.preventDefault();
          if (focusedRow.dataset.dir === "1" && focusedRow.dataset.open === "1") {
            onToggle(focusedRow.dataset.path ?? "");
            return;
          }
          // Otherwise go to the enclosing directory: the nearest preceding row
          // with a smaller indent.
          const depth = Number(focusedRow.dataset.depth ?? "0");
          for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
            const candidate = rows[cursor];
            if (candidate && Number(candidate.dataset.depth ?? "0") < depth) {
              focusRow(cursor);
              return;
            }
          }
          return;
        }
        default:
          return;
      }
    },
    [onToggle],
  );

  if (tree.length === 0) {
    return (
      <p className="px-3 py-4 text-body text-muted-foreground">
        {filter.trim() ? strings.filterNoMatch : strings.emptyTree}
      </p>
    );
  }

  return (
    <div
      ref={containerRef}
      className="min-h-0 flex-1 overflow-auto py-1"
      onKeyDown={onKeyDown}
      // The tree is one tab stop, then the arrow keys walk the rows — VS Code's
      // behaviour, and the only workable one here: a 5 000-file repo would
      // otherwise put 5 000 tab stops between the filter box and the viewer.
      tabIndex={0}
      role="group"
      aria-label={strings.files}
    >
      <TreeRows
        nodes={tree}
        depth={0}
        expanded={expanded}
        // A filtered tree only contains matching branches, so leaving them
        // collapsed would hide the very rows the reader asked for.
        forceOpen={filter.trim().length > 0}
        selectedPath={selectedPath}
        selection={selection}
        selectedPathsInOrder={selectedPathsInOrder}
        onRowClick={onRowClick}
        decorations={decorations}
        changedDirs={changedDirs}
        onToggle={onToggle}
        onOpen={onOpen}
        actions={actions}
        strings={strings}
      />
    </div>
  );
}

/**
 * Every directory implied by a list of POSIX paths — `src/a/b.ts` yields `src`
 * and `src/a`.
 *
 * Used twice: "expand all" needs exactly the ids the tree builds for its
 * directories, and the changed-directory tint needs the ancestors of every
 * decorated file. Both would otherwise re-implement the prefix walk.
 */
export function parentDirectories(paths: Iterable<string>): Set<string> {
  const dirs = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    let current = "";
    for (let index = 0; index < parts.length - 1; index += 1) {
      const part = parts[index];
      if (!part) continue;
      current = current ? `${current}/${part}` : part;
      dirs.add(current);
    }
  }
  return dirs;
}

/**
 * Paths matching a filter, as a browser-style "every word must appear"
 * search rather than a glob: `src go` finds `apps/go/src/main.go`.
 *
 * Filtering the flat list (instead of pruning the built tree) keeps the tree
 * builder untouched and means a match inside a directory brings its siblings'
 * ancestors along for free, since the path is still whole.
 */
export function filterFilePaths(files: readonly string[], filter: string): readonly string[] {
  const terms = filter
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) return files;
  return files.filter((file) => {
    const lower = file.toLowerCase();
    return terms.every((term) => lower.includes(term));
  });
}

function TreeRows({
  nodes,
  depth,
  expanded,
  forceOpen,
  selectedPath,
  selection,
  selectedPathsInOrder,
  onRowClick,
  decorations,
  changedDirs,
  onToggle,
  onOpen,
  actions,
  strings,
}: {
  nodes: TreeNode[];
  depth: number;
  expanded: ReadonlySet<string>;
  /** Filtered trees are expanded wholesale — see the caller. */
  forceOpen: boolean;
  selectedPath: string | null;
  selection: ReadonlySet<string>;
  selectedPathsInOrder: () => string[];
  onRowClick: (node: TreeNode, event: ReactMouseEvent) => void;
  decorations?: ReadonlyMap<string, FileStatusDecoration>;
  changedDirs: ReadonlySet<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string, options?: FileOpenOptions) => void;
  actions?: FileTreeActions;
  strings: ExplorerStrings;
}) {
  return (
    <>
      {nodes.map((node) => {
        const isOpen = forceOpen || expanded.has(node.path);
        // The picked rows win; with nothing picked, "selected" means "the file
        // the editor has open", which is what a restore or a reveal leaves.
        const isSelected =
          selection.size > 0 ? selection.has(node.path) : selectedPath === node.path;
        const decoration = node.dir ? undefined : decorations?.get(node.path);
        const letter = decoration
          ? statusLetter(decoration.status, decoration.untracked, decoration.conflicted)
          : null;
        /** This row is one of several picked rows: the menu may act on all of them. */
        const inMultiSelection = selection.size > 1 && selection.has(node.path);
        /** Where "new file"/"new folder" lands when asked for from this row. */
        const createDir = dropDirectory(node.path, node.dir);
        const droppable = Boolean(actions?.onMoveEntry) && node.dir;
        const row = (
            <button
              type="button"
              onClick={(event) => onRowClick(node, event)}
              // VS Code's second half of the same gesture: a double click turns
              // the preview tab into a permanent one. A directory row is left
              // alone — double-clicking a folder there only re-toggles it.
              onDoubleClick={() => {
                if (!node.dir) onOpen(node.path, { preview: false });
              }}
              draggable={Boolean(actions?.onMoveEntry)}
              onDragStart={(event) => {
                // The drag payload is the path itself: the drop handler needs
                // to know what moved, and the browser keeps it across the fold.
                event.dataTransfer.setData("text/plain", node.path);
                event.dataTransfer.setData("application/x-multica-path", node.path);
                event.dataTransfer.effectAllowed = "move";
              }}
              // Only folders accept a drop, and `preventDefault` on dragover is
              // what makes the cursor say "you may drop here" at all.
              onDragOver={
                droppable
                  ? (event) => {
                      const source = event.dataTransfer.getData("application/x-multica-path");
                      if (!source || !canDropInto(source, node.path)) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                    }
                  : undefined
              }
              onDrop={
                droppable
                  ? (event) => {
                      const source =
                        event.dataTransfer.getData("application/x-multica-path") ||
                        event.dataTransfer.getData("text/plain");
                      // Refuse *before* claiming the event: `preventDefault` on
                      // an invalid drop is what makes the browser believe the
                      // move happened, and it also swallows the drop that a
                      // valid target further up would have taken.
                      if (!source || !canDropInto(source, node.path)) return;
                      event.preventDefault();
                      actions?.onMoveEntry?.(source, node.path);
                    }
                  : undefined
              }
              // Roving tabindex: the tree container is the single tab stop, the
              // arrow keys move between rows (see `onKeyDown`). A row stays
              // focusable — `tabIndex={-1}` only removes it from tab order.
              tabIndex={-1}
              aria-expanded={node.dir ? isOpen : undefined}
              aria-selected={isSelected}
              data-tree-row="true"
              data-path={node.path}
              data-depth={depth}
              data-dir={node.dir ? "1" : "0"}
              data-open={node.dir ? (isOpen ? "1" : "0") : undefined}
              className={[
                "relative flex w-full items-center gap-1 rounded-sm py-[3px] pr-2 text-left text-[12px] leading-5 outline-none",
                // VS Code's list selection is a filled, high-contrast band, not
                // the barely-tinted hover colour: with 5 000 rows on screen the
                // active file has to be findable at a glance. The inset ring
                // keeps the band visible on both themes.
                isSelected
                  ? "bg-primary/15 font-medium text-foreground ring-1 ring-inset ring-primary/40"
                  : "text-foreground/90 hover:bg-accent/60 focus-visible:bg-accent/60",
              ].join(" ")}
              style={{ paddingLeft: depth * INDENT_PX + 6 }}
              title={node.path}
            >
              {isSelected && (
                <span
                  className="pointer-events-none absolute inset-y-0 left-0 w-[2px] rounded-full bg-primary"
                  aria-hidden="true"
                />
              )}
              {node.dir ? (
                isOpen ? (
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                )
              ) : (
                <span className="w-3.5 shrink-0" aria-hidden="true" />
              )}
              {node.dir ? (
                <FolderOpen
                  className={[
                    "size-3.5 shrink-0",
                    changedDirs.has(node.path) ? "text-foreground/70" : "text-muted-foreground",
                  ].join(" ")}
                  aria-hidden="true"
                />
              ) : (
                // The glyph says *what the file is*; the git colour stays on the
                // name and the letter, so "a modified TypeScript file" reads as
                // two independent facts instead of one muddy tint.
                <FileTypeIcon path={node.path} />
              )}
              <span
                className={[
                  "min-w-0 flex-1 truncate",
                  letter
                    ? statusColorClass(decoration?.status, decoration?.untracked, decoration?.conflicted)
                    : "",
                ].join(" ")}
              >
                {node.name}
              </span>
              {letter && (
                <span
                  className={[
                    "shrink-0 text-[10px] font-medium tabular-nums",
                    statusColorClass(decoration?.status, decoration?.untracked, decoration?.conflicted),
                  ].join(" ")}
                  aria-hidden="true"
                >
                  {letter}
                </span>
              )}
            </button>
        );
        return (
          <Fragment key={node.path}>
            {!actions ? (
              row
            ) : (
              // VS Code's explorer menu: create inside, rename, delete, then the
              // read-shaped commands. Folders get the same menu — "new file in
              // this folder" is the whole reason the folder row exists — while
              // a file row scopes creation to its own directory.
              <ContextMenu>
                <ContextMenuTrigger render={row} />
                <ContextMenuContent>
                  {/*
                   * A row inside a multi-row selection offers the batch copy
                   * first, because that is what the reader meant by picking
                   * several rows. The single-row commands stay below it: they
                   * still act on *this* row, and hiding them would make the menu
                   * change shape for no reason the reader can see.
                   */}
                  {inMultiSelection && actions.onCopyPaths && (
                    <>
                      <ContextMenuItem onClick={() => actions.onCopyPaths?.(selectedPathsInOrder())}>
                        <Copy />
                        {`${strings.copySelectedPaths} (${selection.size})`}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                    </>
                  )}
                  {actions.onNewEntry && (
                    <>
                      <ContextMenuItem onClick={() => actions.onNewEntry?.(createDir, "file")}>
                        <FilePlus />
                        {strings.newFile}
                      </ContextMenuItem>
                      <ContextMenuItem onClick={() => actions.onNewEntry?.(createDir, "directory")}>
                        <FolderPlus />
                        {strings.newFolder}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                    </>
                  )}
                  {actions.onRenameEntry && (
                    <ContextMenuItem onClick={() => actions.onRenameEntry?.(node.path)}>
                      <PencilLine />
                      {strings.renameEntry}
                    </ContextMenuItem>
                  )}
                  {actions.onDeleteEntry && (
                    <ContextMenuItem onClick={() => actions.onDeleteEntry?.(node.path, node.dir)}>
                      <Trash2 />
                      {strings.deleteEntry}
                    </ContextMenuItem>
                  )}
                  {(actions.onNewEntry || actions.onRenameEntry || actions.onDeleteEntry) && (
                    <ContextMenuSeparator />
                  )}
                  {!node.dir && (
                    <>
                      <ContextMenuItem onClick={() => actions.onOpen(node.path, { preview: false })}>
                        <FileText />
                        {strings.openFile}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                    </>
                  )}
                  <ContextMenuItem onClick={() => actions.onCopyPath(node.path)}>
                    <Copy />
                    {strings.copyPath}
                  </ContextMenuItem>
                  <ContextMenuItem onClick={() => actions.onCopyRelativePath(node.path)}>
                    <Copy />
                    {strings.copyRelativePath}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem onClick={() => actions.onShowInFolder(node.path)}>
                    <ExternalLink />
                    {strings.showInFolder}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            )}
            {node.dir && isOpen && node.children.length > 0 && (
              <TreeRows
                nodes={node.children}
                depth={depth + 1}
                expanded={expanded}
                forceOpen={forceOpen}
                selectedPath={selectedPath}
                selection={selection}
                selectedPathsInOrder={selectedPathsInOrder}
                onRowClick={onRowClick}
                decorations={decorations}
                changedDirs={changedDirs}
                onToggle={onToggle}
                onOpen={onOpen}
                actions={actions}
                strings={strings}
              />
            )}
          </Fragment>
        );
      })}
    </>
  );
}
