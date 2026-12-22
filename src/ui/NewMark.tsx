import { UserPlusIcon } from "@phosphor-icons/react/UserPlus";
import { Mark } from "./Mark";

export function NewMark() {
  return (
    <Mark className="new-mark" label="New contact: you haven't replied yet">
      <UserPlusIcon size={15} weight="fill" />
    </Mark>
  );
}
