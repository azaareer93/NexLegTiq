// Its own entry (not the barrel): the composer pulls AntD's TextArea into the first load of every app otherwise (D-245).
export { MessageComposer, MessageList, useOutbox } from './components/Messages/Messages';
export type { ChatMessage } from './components/Messages/Messages';
