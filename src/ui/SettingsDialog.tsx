import { useState, useSyncExternalStore } from "react";
import { changeSettings, onSettingsChange, settings, settingsRevision, type Settings } from "../settings";
import { Modal } from "./Modal";

const OPTIONS: { key: keyof Settings; label: string; about: string }[] = [
  {
    key: "autoJoin",
    label: "Accept invites automatically",
    about:
      "Joins every room you’re invited to, including any waiting now. Whoever invited you can see that you joined.",
  },
  {
    key: "autoTrust",
    label: "Trust new devices when I reply",
    about:
      "A bridge encrypts with its own device, under other people’s names. With this on, replying in a chat that warns of one trusts it everywhere, without Mark trusted.",
  },
];

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  useSyncExternalStore(onSettingsChange, settingsRevision);
  const [error, setError] = useState("");
  const now = settings();

  const change = (key: keyof Settings, on: boolean) => {
    setError("");
    try {
      changeSettings({ [key]: on });
    } catch {
      setError("That couldn’t be saved in this browser.");
    }
  };

  return (
    <Modal title="Settings" onClose={onClose}>
      {OPTIONS.map(({ key, label, about }) => (
        <label className="setting" key={key}>
          <input
            type="checkbox"
            checked={now[key]}
            aria-describedby={`setting-${key}`}
            aria-label={label}
            onChange={(e) => change(key, e.target.checked)}
          />
          <span>
            <strong>{label}</strong>
            <span id={`setting-${key}`} className="muted small">
              {about}
            </span>
          </span>
        </label>
      ))}
      {error && <p className="error">{error}</p>}
      <p className="muted small">Kept in this browser only, until you sign out.</p>
    </Modal>
  );
}
