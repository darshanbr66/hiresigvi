import { useState, type InputHTMLAttributes } from "react";
import { Icon } from "./Icon";

/**
 * A password field with its own show/hide toggle (eye / eye-off) inside the
 * input. Hidden by default; each instance keeps independent visibility.
 * It only reveals what the user has typed into this field — it never loads
 * or shows a stored password. Drop-in for `<input type="password">` inside a
 * `.field` label, so existing field styling and validation are unchanged.
 */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [visible, setVisible] = useState(false);

  return (
    <span className="password-input">
      <input {...props} type={visible ? "text" : "password"} />
      <button
        type="button"
        className="password-input-toggle"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        disabled={props.disabled}
      >
        <Icon name={visible ? "eyeOff" : "eye"} size={18} />
      </button>
    </span>
  );
}
