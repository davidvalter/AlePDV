/**
 * Único ponto que fala com a janela. Existe separado para que o poller (e os
 * testes dele) não dependa de `electron` para ser exercitado.
 */
import { BrowserWindow } from 'electron';

export function enviarParaRenderer(canal: string, payload: unknown): void {
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) {
        win.webContents.send(canal, payload);
    }
}
