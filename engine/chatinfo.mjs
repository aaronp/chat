import { Reject } from './events.mjs';

// What the chat is called. The first `chat.created` fixes its ID (from the envelope) and title; events may precede it.
export const initial = { id: null, title: null };

export const id = (state) => state.chat.id;
export const title = (state) => state.chat.title;

export const handlers = {
  'chat.created': (slice, { chat, data }) => {
    if (slice.id !== null) throw new Reject('this chat has already been created');
    const title = data.title.trim();
    if (!title) throw new Reject('a chat needs a title');
    if (title.length > 100) throw new Reject('a chat title can be at most 100 characters');
    return { id: chat, title };
  },
};
