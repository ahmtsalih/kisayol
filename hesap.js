// Rota sırasını arka planda hesaplar, böylece ekran donmaz.
importScripts('rota.js');
self.onmessage = (e) => self.postMessage(self.Rota[e.data.fn](...e.data.args));
