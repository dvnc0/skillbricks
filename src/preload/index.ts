import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { OpName } from '../core/ops';
import type { SkillbricksApi } from './api';

const api: SkillbricksApi = {
  invoke: (name, input) => ipcRenderer.invoke('op', name, input),
  onProgress: (listener) => {
    const forward = (_event: IpcRendererEvent, name: OpName, message: string) => listener(name, message);
    ipcRenderer.on('progress', forward);
    return () => ipcRenderer.off('progress', forward);
  },
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  pickSaveFile: (suggested) => ipcRenderer.invoke('pick-save-file', suggested),
};
contextBridge.exposeInMainWorld('skillbricks', api);
