/** Мост комнаты урока: страница видит только эти вызовы. */

import { contextBridge, ipcRenderer } from 'electron';

import { TUTOR_CHANNEL, type FromPage, type ToPage } from './tutorContract';

contextBridge.exposeInMainWorld('tutor', {
  send: (message: FromPage) => ipcRenderer.send(TUTOR_CHANNEL, message),
  mic: (frame: Float32Array, playing: number) => ipcRenderer.send(`${TUTOR_CHANNEL}:mic`, frame, playing),
  on: (listener: (message: ToPage) => void) => {
    ipcRenderer.on(TUTOR_CHANNEL, (_event, message: ToPage) => listener(message));
  },
});
