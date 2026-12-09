// Movies: the "send to a room" states. Tapping a room never closes the sheet silently: the card shows Sending, then Playing in <Room> once
// the play call returns OK, or a failure line if it does not. onState gets { state: 'sending' | 'ok' | 'err', text } and always ends on
// 'ok' or 'err'. post() is the play call and resolves to the server's JSON ({ ok, room }).
export async function sendToRoom({ room, post, onState }) {
  const name = (room && room.name) || 'the room';
  onState({ state: 'sending', text: `Sending to ${name}\u2026` });
  try {
    const j = await post();
    if (j && j.ok) { onState({ state: 'ok', text: `Playing in ${(j.room && String(j.room)) || name}` }); return true; }
    onState({ state: 'err', text: `Couldn't play in ${name}` });
  } catch {
    onState({ state: 'err', text: `Couldn't reach ${name}` });
  }
  return false;
}
