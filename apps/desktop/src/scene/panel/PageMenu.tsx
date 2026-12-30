import { DotsThree } from "@phosphor-icons/react";
import { type ReactNode, useRef, useState } from "react";
import { ContextMenu, type ContextMenuPosition } from "../../components/ui/ContextMenu";

const MENU_WIDTH = 256;

/** What is rarely needed on a page, behind one button at the end of its title. */
export function PageMenu({
  label = "More",
  icon,
  title,
  disabled = false,
  children,
}: {
  label?: string;
  icon?: ReactNode;
  title?: string;
  disabled?: boolean;
  /** `ContextMenuItem`s; `close` puts the menu away again. */
  children: (close: () => void) => ReactNode;
}) {
  const [at, setAt] = useState<ContextMenuPosition | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setAt(null);
    // A dialog that opens from here gives the keyboard back to this button.
    button.current?.focus();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="page-icon"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        title={title}
        disabled={disabled}
        onClick={(event) => {
          const { right, bottom } = event.currentTarget.getBoundingClientRect();
          setAt({ x: right - MENU_WIDTH, y: bottom + 4 });
        }}
      >
        {icon ?? <DotsThree size={24} weight="bold" aria-hidden="true" />}
      </button>
      {at ? (
        <ContextMenu label={label} position={at} onClose={() => setAt(null)}>
          {children(close)}
        </ContextMenu>
      ) : null}
    </>
  );
}
