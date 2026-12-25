import { ChatGreetingSurface } from "@bigbud/ui/chatGreetingSurface";
import { useContext } from "react";

import { ChatGreetingMomentSlot } from "../../moments/ChatGreetingMomentSlot";
import { MomentsSuppressedContext } from "../../moments/MomentsSuppressedContext";
import { BigbudLogo } from "../../sidebar/SidebarProjectItem";

/**
 * A moment shows only with an eligible greeting (`greeting != null`, so never on a loading
 * thread or the no-active-thread screen), outside the side chat, where the chat view provides it.
 */
export function ChatGreeting(props: { greeting?: string | null; shimmer?: boolean }) {
  const Moment = useContext(ChatGreetingMomentSlot);
  const suppressed = useContext(MomentsSuppressedContext);
  const showMoment = props.greeting != null && !suppressed && Moment !== null;
  return (
    <ChatGreetingSurface Logo={BigbudLogo} {...props} moment={showMoment ? <Moment /> : null} />
  );
}
