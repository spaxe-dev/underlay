import type {
  AppInfo,
  BoardBackground,
  DesktopSurfaceStatus,
  ExportFormat,
  Settings,
  StartupSurface,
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
  surfaceStatus: DesktopSurfaceStatus | null;
  surfaceBusy: boolean;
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
  onEnterSurface: () => void;
  onLeaveSurface: () => void;
  onToggleSurfaceInteractive: () => void;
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

const STARTUP_SURFACE_OPTIONS: Array<{
  value: StartupSurface;
  label: string;
  title: string;
}> = [
  {
    value: "window",
    label: "Window",
    title: "Show the normal editor window when Underlay starts.",
  },
  {
    value: "tray",
    label: "Tray",
    title: "Start quietly in the notification area.",
  },
  {
    value: "canvas",
    label: "Canvas",
    title:
      "Attach the board behind desktop icons at startup, without showing an editor window.",
  },
];

export function SettingsDialog({
  open,
  onClose,
  settings,
  boardName,
  boardBackground,
  desktopAvailable,
  desktopMode,
  surfaceStatus,
  surfaceBusy,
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
  onEnterSurface,
  onLeaveSurface,
  onToggleSurfaceInteractive,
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
            Underlay {appInfo?.version ?? "…"}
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
              onClick={() => onExport("underlay")}
              disabled={exporting}
            >
              <Icon name="download" size={15} />
              Export Underlay…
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
            Underlay boards stay fully editable with every Underlay feature. The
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
            description="Start Underlay quietly in the tray when you sign in to Windows."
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
            description="Closing the window keeps Underlay running in the tray. Ctrl+Alt+B shows it again."
            checked={settings.closeToTray}
            onChange={(checked) => onUpdateSettings({ closeToTray: checked })}
          />

          <div className="field">
            <span className="field__label">When Underlay starts</span>
            <div className="segmented" role="group" aria-label="Startup surface">
              {STARTUP_SURFACE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`segmented__option ${
                    settings.startupSurface === option.value
                      ? "segmented__option--active"
                      : ""
                  }`}
                  aria-pressed={settings.startupSurface === option.value}
                  title={option.title}
                  onClick={() => onUpdateSettings({ startupSurface: option.value })}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <span className="field__hint">
              Canvas attaches behind desktop icons without showing an editor
              window. Launch at login stays quiet unless Canvas is selected.
              This choice takes effect on the next launch.
            </span>
          </div>

          <div className="settings-callout">
            <div className="settings-callout__copy">
              <strong>
                {surfaceStatus?.attached
                  ? "Desktop canvas is on"
                  : "Desktop canvas behind icons"}
              </strong>
              <p>
                Your board becomes the desktop background layer. Click notes to
                edit, drag and draw directly. Desktop icons, the taskbar and
                apps stay usable; Alt+right-click opens the Windows desktop
                menu.
              </p>
              {surfaceStatus?.disabled && (
                <p className="field__error">
                  Safe mode is active. Restart Underlay without --safe-mode to use
                  the desktop canvas.
                </p>
              )}
              {surfaceStatus?.attached && surfaceStatus.iconGeometry === "unavailable" && (
                <p className="field__error">
                  Desktop icon positions could not be read. Clicks in the icon
                  area are passed to Windows instead.
                </p>
              )}
              {surfaceStatus?.attached && surfaceStatus.warning && (
                <p className="field__hint">{surfaceStatus.warning}</p>
              )}
            </div>
            <button
              type="button"
              className="btn btn--small btn--ghost"
              onClick={surfaceStatus?.attached ? onLeaveSurface : onEnterSurface}
              disabled={
                surfaceBusy ||
                surfaceStatus?.supported === false ||
                surfaceStatus?.disabled === true
              }
            >
              <Icon name="monitor" size={15} />
              {surfaceStatus?.attached ? "Return to window" : "Use desktop canvas"}
            </button>
          </div>

          {surfaceStatus?.attached && (
            <ToggleRow
              label="Canvas editing"
              description="Turn this off to let every click reach desktop icons and apps. Press Ctrl+Alt+X to resume editing."
              checked={surfaceStatus.interactive}
              onChange={onToggleSurfaceInteractive}
              disabled={surfaceBusy}
              warning={
                surfaceStatus.interactive
                  ? undefined
                  : "Canvas input is paused by the native host; use Ctrl+Alt+X from any app to resume."
              }
            />
          )}

          <div className="settings-callout">
            <div className="settings-callout__copy">
              <strong>
                {desktopMode
                  ? "Legacy desktop mode is on"
                  : "Legacy always-on-bottom mode"}
              </strong>
              <p>
                A full-screen window kept below other apps, used when the
                desktop canvas is unavailable. It sits above desktop icons, so
                prefer the desktop canvas on supported Windows builds.
              </p>
            </div>
            <button
              type="button"
              className="btn btn--small btn--ghost"
              onClick={onToggleDesktop}
              disabled={surfaceStatus?.attached === true}
              title={
                surfaceStatus?.attached
                  ? "Turn off the desktop canvas first"
                  : undefined
              }
            >
              <Icon name="monitor" size={15} />
              {desktopMode ? "Exit legacy mode" : "Enter legacy mode"}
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
                <dd>Show, hide, or return to the window</dd>
              </div>
              <div>
                <dt>Ctrl+Alt+W</dt>
                <dd>Toggle the desktop canvas</dd>
              </div>
              <div>
                <dt>Ctrl+Alt+X</dt>
                <dd>Click-through or pause canvas input</dd>
              </div>
              <div>
                <dt>Ctrl+Alt+D</dt>
                <dd>Toggle legacy desktop mode</dd>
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
            Saves are written atomically. Underlay keeps a previous copy, periodic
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
          Underlay is a local-first desktop thinking space. No account, no network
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
