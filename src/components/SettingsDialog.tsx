import type {
  AppInfo,
  BoardBackground,
  ExportFormat,
  Settings,
  StorageInfo,
  StickyColor,
  ThemeMode,
} from "../types";
import {
  BOARD_BACKGROUNDS,
  STICKY_PALETTES,
  formatBytes,
} from "../lib/settings";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { ToggleRow } from "./Toggle";

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  settings: Settings;
  boardName: string;
  boardBackground: string;
  desktopAvailable: boolean;
  desktopMode: boolean;
  autostart: boolean | null;
  autostartBusy: boolean;
  hotkeyFailures: string[];
  appInfo: AppInfo | null;
  storageInfo: StorageInfo | null;
  exporting: boolean;
  onUpdateSettings: (patch: Partial<Settings>) => void;
  onBoardBackground: (background: BoardBackground) => void;
  onRenameBoard: () => void;
  onAutostartChange: (enabled: boolean) => void;
  onToggleDesktop: () => void;
  onRevealDataDir: () => void;
  onImport: () => void;
  onExport: (format: ExportFormat) => void;
  onExportImage: () => void;
}

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function SettingsDialog({
  open,
  onClose,
  settings,
  boardName,
  boardBackground,
  desktopAvailable,
  desktopMode,
  autostart,
  autostartBusy,
  hotkeyFailures,
  appInfo,
  storageInfo,
  exporting,
  onUpdateSettings,
  onBoardBackground,
  onRenameBoard,
  onAutostartChange,
  onToggleDesktop,
  onRevealDataDir,
  onImport,
  onExport,
  onExportImage,
}: SettingsDialogProps) {
  const backgroundKeys = Object.keys(BOARD_BACKGROUNDS) as BoardBackground[];
  const stickyKeys = Object.keys(STICKY_PALETTES) as StickyColor[];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Settings"
      description="Appearance, desktop behaviour and where your boards live."
      className="dialog--settings"
      footer={
        <div className="dialog-actions dialog-actions--spread">
          <span className="settings-version">
            Vanvas {appInfo?.version ?? "…"}
          </span>
          <button type="button" className="btn btn--primary" onClick={onClose}>
            Done
          </button>
        </div>
      }
    >
      <section className="settings-section" aria-labelledby="settings-appearance">
        <h3 id="settings-appearance" className="settings-section__title">
          Appearance
        </h3>

        <div className="field">
          <span className="field__label">Interface theme</span>
          <div className="segmented" role="group" aria-label="Interface theme">
            {THEME_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`segmented__option ${
                  settings.theme === option.value ? "segmented__option--active" : ""
                }`}
                aria-pressed={settings.theme === option.value}
                onClick={() => onUpdateSettings({ theme: option.value })}
              >
                <Icon
                  name={option.value === "dark" ? "moon" : "sun"}
                  size={16}
                />
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field__label">New board background</span>
          <div className="swatch-row">
            {backgroundKeys.map((key) => {
              const preset = BOARD_BACKGROUNDS[key];
              const active = settings.defaultBackground === key;
              return (
                <button
                  key={key}
                  type="button"
                  className={`swatch ${active ? "swatch--active" : ""}`}
                  aria-pressed={active}
                  onClick={() => onUpdateSettings({ defaultBackground: key })}
                  title={`${preset.label}${preset.darkCanvas ? " (dark)" : ""}`}
                >
                  <span
                    className="swatch__chip"
                    style={{ background: preset.color }}
                    aria-hidden="true"
                  >
                    {active && <Icon name="check" size={13} />}
                  </span>
                  <span className="swatch__label">{preset.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="field">
          <span className="field__label">New sticky note colour</span>
          <div className="swatch-row">
            {stickyKeys.map((key) => {
              const palette = STICKY_PALETTES[key];
              const active = settings.stickyColor === key;
              return (
                <button
                  key={key}
                  type="button"
                  className={`swatch ${active ? "swatch--active" : ""}`}
                  aria-pressed={active}
                  onClick={() => onUpdateSettings({ stickyColor: key })}
                  title={palette.label}
                >
                  <span
                    className="swatch__chip swatch__chip--round"
                    style={{
                      background: palette.fill,
                      borderColor: palette.border,
                    }}
                    aria-hidden="true"
                  >
                    {active && <Icon name="check" size={13} />}
                  </span>
                  <span className="swatch__label">{palette.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="settings-board">
        <h3 id="settings-board" className="settings-section__title">
          This board
        </h3>

        <div className="field">
          <span className="field__label">Name</span>
          <div className="inline-control">
            <span className="inline-control__value">{boardName}</span>
            <button type="button" className="btn btn--small btn--ghost" onClick={onRenameBoard}>
              <Icon name="pencil" size={14} />
              Rename
            </button>
          </div>
        </div>

        <div className="field">
          <span className="field__label">Board background</span>
          <div className="swatch-row">
            {backgroundKeys.map((key) => {
              const preset = BOARD_BACKGROUNDS[key];
              const active = boardBackground === preset.color;
              return (
                <button
                  key={key}
                  type="button"
                  className={`swatch ${active ? "swatch--active" : ""}`}
                  aria-pressed={active}
                  onClick={() => onBoardBackground(key)}
                  title={preset.label}
                >
                  <span
                    className="swatch__chip"
                    style={{ background: preset.color }}
                    aria-hidden="true"
                  >
                    {active && <Icon name="check" size={13} />}
                  </span>
                  <span className="swatch__label">{preset.label}</span>
                </button>
              );
            })}
          </div>
          <span className="field__hint">
            Board background is saved with this board. A dark canvas works best
            with the dark interface theme.
          </span>
        </div>

        <div className="field">
          <span className="field__label">Import and export</span>
          <div className="button-row">
            <button type="button" className="btn btn--ghost" onClick={onImport}>
              <Icon name="folder" size={15} />
              Import board…
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => onExport("vanvas")}
              disabled={exporting}
            >
              <Icon name="download" size={15} />
              Export Vanvas…
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => onExport("excalidraw")}
              disabled={exporting}
            >
              <Icon name="export" size={15} />
              Export Excalidraw…
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={onExportImage}
              disabled={exporting}
            >
              <Icon name="image" size={15} />
              {exporting ? "Preparing image…" : "Export PNG…"}
            </button>
          </div>
          <span className="field__hint">
            Vanvas boards stay fully editable with every Vanvas feature. The
            Excalidraw export is portable to other whiteboard tools.
          </span>
        </div>
      </section>

      {desktopAvailable ? (
        <section className="settings-section" aria-labelledby="settings-desktop">
          <h3 id="settings-desktop" className="settings-section__title">
            Desktop
          </h3>

          <ToggleRow
            label="Launch at login"
            description="Start Vanvas quietly in the tray when you sign in to Windows."
            checked={autostart === true}
            onChange={onAutostartChange}
            disabled={autostart === null || autostartBusy}
            warning={
              autostart === null
                ? "Checking Windows startup status…"
                : autostartBusy
                  ? "Updating Windows startup…"
                  : undefined
            }
          />
          <ToggleRow
            label="Close to tray"
            description="Closing the window keeps Vanvas running in the tray. Ctrl+Alt+B shows it again."
            checked={settings.closeToTray}
            onChange={(checked) => onUpdateSettings({ closeToTray: checked })}
          />

          <div className="settings-callout">
            <div className="settings-callout__copy">
              <strong>{desktopMode ? "Desktop mode is on" : "Desktop presentation mode"}</strong>
              <p>
                The canvas sits behind ordinary windows and above the desktop.
                Use click-through to click apps and desktop icons underneath.
                The taskbar stays usable.
              </p>
            </div>
            <button type="button" className="btn btn--small btn--ghost" onClick={onToggleDesktop}>
              <Icon name="monitor" size={15} />
              {desktopMode ? "Exit desktop mode" : "Enter desktop mode"}
            </button>
          </div>

          <div className="hotkey-card">
            <div className="hotkey-card__header">
              <Icon name="keyboard" size={16} />
              <span>Global hotkeys</span>
            </div>
            <dl className="hotkey-list">
              <div>
                <dt>Ctrl+Alt+B</dt>
                <dd>Show or hide the canvas</dd>
              </div>
              <div>
                <dt>Ctrl+Alt+D</dt>
                <dd>Toggle desktop mode</dd>
              </div>
              <div>
                <dt>Ctrl+Alt+X</dt>
                <dd>Toggle click-through</dd>
              </div>
            </dl>
            {hotkeyFailures.length > 0 && (
              <p className="field__error" role="alert">
                Some hotkeys could not be registered: {hotkeyFailures.join("; ")}
              </p>
            )}
          </div>
        </section>
      ) : (
        <section className="settings-section" aria-labelledby="settings-preview">
          <h3 id="settings-preview" className="settings-section__title">
            Desktop preview
          </h3>
          <div className="settings-callout settings-callout--muted">
            <div className="settings-callout__copy">
              <strong>This is the browser preview.</strong>
              <p>
                Boards are stored in this browser profile. The installed desktop
                app adds disk saves on D:, global hotkeys, desktop mode and
                launch at login.
              </p>
            </div>
          </div>
        </section>
      )}

      <section className="settings-section" aria-labelledby="settings-storage">
        <h3 id="settings-storage" className="settings-section__title">
          Your data
        </h3>

        <div className="field">
          <span className="field__label">Data folder</span>
          <div className="inline-control">
            <code className="path-text">
              {storageInfo?.dataRoot ?? appInfo?.dataRoot ?? "Loading…"}
            </code>
            {desktopAvailable && (
              <button type="button" className="btn btn--small btn--ghost" onClick={onRevealDataDir}>
                <Icon name="external" size={14} />
                Open folder
              </button>
            )}
          </div>
          {storageInfo && (
            <div className="storage-stats">
              <span>{storageInfo.boardCount} boards</span>
              <span>{formatBytes(storageInfo.boardBytes)}</span>
              <span>{storageInfo.backupCount} backups</span>
              <span>{storageInfo.trashCount} in trash</span>
            </div>
          )}
          <span className="field__hint">
            Saves are written atomically. Vanvas keeps a previous copy, periodic
            snapshots, and interrupted-save recovery. Deleted boards go to the
            trash folder instead of being erased.
          </span>
        </div>

        <div className="field">
          <span className="field__label">Keyboard shortcuts</span>
          <dl className="shortcut-grid">
            <div>
              <dt>Ctrl+S</dt>
              <dd>Save now</dd>
            </div>
            <div>
              <dt>Ctrl+,</dt>
              <dd>Open settings</dd>
            </div>
            <div>
              <dt>Ctrl+Z</dt>
              <dd>Undo</dd>
            </div>
            <div>
              <dt>Ctrl+Shift+Z</dt>
              <dd>Redo</dd>
            </div>
            <div>
              <dt>Scroll</dt>
              <dd>Pan the canvas</dd>
            </div>
            <div>
              <dt>Ctrl+Scroll</dt>
              <dd>Zoom</dd>
            </div>
            <div>
              <dt>Double-click</dt>
              <dd>Edit a note or label</dd>
            </div>
          </dl>
        </div>
      </section>

      <section className="settings-section settings-section--about" aria-labelledby="settings-about">
        <h3 id="settings-about" className="settings-section__title">
          About
        </h3>
        <p className="settings-about">
          Vanvas is a local-first desktop thinking space. No account, no network
          requests, no telemetry. Everything you make stays on this computer.
        </p>
        {appInfo && (
          <p className="settings-about__meta">
            Version {appInfo.version} · {appInfo.identifier}
            {appInfo.logPath && <> · Log: {appInfo.logPath}</>}
          </p>
        )}
      </section>
    </Dialog>
  );
}
