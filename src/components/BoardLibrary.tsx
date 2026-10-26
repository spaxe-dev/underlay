import { useMemo, useState } from "react";
import type { BoardSummary } from "../types";
import { formatBytes, formatRelativeTime } from "../lib/settings";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";

interface BoardLibraryProps {
  open: boolean;
  boards: BoardSummary[];
  activeBoardId: string | null;
  busy: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
  onCreate: () => void;
  onRename: (board: BoardSummary) => void;
  onDuplicate: (id: string) => void;
  onDelete: (board: BoardSummary) => void;
  onImport: () => void;
}

export function BoardLibrary({
  open,
  boards,
  activeBoardId,
  busy,
  onClose,
  onOpen,
  onCreate,
  onRename,
  onDuplicate,
  onDelete,
  onImport,
}: BoardLibraryProps) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return boards;
    return boards.filter((board) => board.name.toLowerCase().includes(needle));
  }, [boards, query]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Boards"
      description="Everything lives on this computer. Open a board or start a new one."
      className="dialog--library"
      footer={
        <div className="library-footer">
          <span>
            {boards.length} {boards.length === 1 ? "board" : "boards"} · Saved
            automatically
          </span>
          <span className="library-footer__hint">Ctrl+S saves immediately</span>
        </div>
      }
    >
      <div className="library-toolbar">
        <label className="search-field">
          <Icon name="search" size={16} />
          <span className="visually-hidden">Search boards</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find a board…"
          />
        </label>
        <div className="library-toolbar__actions">
          <button type="button" className="btn btn--ghost" onClick={onImport} disabled={busy}>
            <Icon name="folder" size={16} />
            Import
          </button>
          <button type="button" className="btn btn--primary" onClick={onCreate} disabled={busy}>
            <Icon name="plus" size={16} />
            New board
          </button>
        </div>
      </div>

      <div className="board-list" aria-busy={busy}>
        {filtered.length === 0 && (
          <div className="empty-state">
            <Icon name="boards" size={26} />
            <p>
              {boards.length === 0
                ? "No boards yet. Start with a fresh canvas."
                : "No boards match that search."}
            </p>
          </div>
        )}
        {filtered.map((board) => {
          const isActive = board.id === activeBoardId;
          return (
            <div
              key={board.id}
              className={`board-row ${isActive ? "board-row--active" : ""}`}
            >
              <button
                type="button"
                className="board-row__main"
                onClick={() => onOpen(board.id)}
                disabled={busy}
                title={isActive ? "This board is already open" : `Open ${board.name}`}
              >
                <span className="board-row__mark" aria-hidden="true">
                  <Icon name="boards" size={17} />
                </span>
                <span className="board-row__copy">
                  <span className="board-row__name">
                    {board.name}
                    {isActive && <span className="badge">Open</span>}
                  </span>
                  <span className="board-row__meta">
                    {board.elementCount}{" "}
                    {board.elementCount === 1 ? "item" : "items"} · Updated{" "}
                    {formatRelativeTime(board.updatedAt)} · {formatBytes(board.sizeBytes)}
                  </span>
                </span>
              </button>
              <div className="board-row__actions">
                <button
                  type="button"
                  className="icon-button icon-button--small"
                  onClick={() => onRename(board)}
                  aria-label={`Rename ${board.name}`}
                  title="Rename"
                  disabled={busy}
                >
                  <Icon name="pencil" size={15} />
                </button>
                <button
                  type="button"
                  className="icon-button icon-button--small"
                  onClick={() => onDuplicate(board.id)}
                  aria-label={`Duplicate ${board.name}`}
                  title="Duplicate"
                  disabled={busy}
                >
                  <Icon name="copy" size={15} />
                </button>
                <button
                  type="button"
                  className="icon-button icon-button--small icon-button--danger"
                  onClick={() => onDelete(board)}
                  aria-label={`Delete ${board.name}`}
                  title="Delete"
                  disabled={busy}
                >
                  <Icon name="trash" size={15} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}
