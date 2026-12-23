import { keyParts, useBindings, type ActionId } from "../shortcuts";
import { Kbd } from "./primitives";

/** The first key bound to an action, as keycaps. */
export function Keys({ id }: { id: ActionId }) {
  const keys = useBindings(id);
  if (!keys[0]) return null;
  return <KeyCaps binding={keys[0]} />;
}

export function KeyCaps({ binding }: { binding: string }) {
  return (
    <>
      {keyParts(binding).map((p, i) => (
        <Kbd key={i}>{p}</Kbd>
      ))}
    </>
  );
}
