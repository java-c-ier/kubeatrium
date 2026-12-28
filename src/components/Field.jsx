import { useId } from 'react';

// A labelled input. The label is only as wide as its text, so clicking the space around a field does not focus it.
// `button` sits inside the input's right edge.
export default function Field({ label, button, ...input }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className={`field-input ${button ? 'with-button' : ''}`}>
        <input id={id} {...input} />
        {button}
      </div>
    </div>
  );
}
