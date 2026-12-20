const WERSJA = 'v16';
const CACHE_NAME = `travel-pwa-${WERSJA}`;

// Lista URL-ów do wstępnego zapisania w cache (precache)
const URLS_TO_CACHE = [
  './',
  './index.html',
  './completed.html',
  './style.css',
  './main.js',
  './completed.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png'
];

// 1. INSTALL: wstępne zapisanie w cache (precache z pominięciem HTTP cache)
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(
        URLS_TO_CACHE.map((url) => new Request(url, { cache: 'reload' }))
      )
    )
  );
  self.skipWaiting();
});

// 2. ACTIVATE: usuwanie starych wersji cache
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

// 3. FETCH: strategia Offline-First (Cache-First, ale z pominięciem /api/)
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Pomijamy nie-GET żądania, schematy systemowe oraz wszystkie zapytania do /api/
  if (
    event.request.method !== 'GET' ||
    !event.request.url.startsWith('http') ||
    url.pathname.startsWith('/api/')
  ) {
    return;
  }

  event.respondWith((async () => {
    // Najpierw szukamy w cache (ignoreSearch potrzebne dla ./?source=pwa i skrótów)
    const cachedResponse = await caches.match(event.request, { ignoreSearch: true });
    if (cachedResponse) {
      return cachedResponse;
    }

    // Jeśli w cache nie ma — próbujemy pobrać z sieci i zapisać w cache
    try {
      const networkResponse = await fetch(event.request);
      if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
        const cache = await caches.open(CACHE_NAME);
        cache.put(event.request, networkResponse.clone());
      }
      return networkResponse;
    } catch (error) {
      // Fallback przy braku sieci i cache
      if (event.request.mode === 'navigate') {
        return caches.match('./index.html');
      }
      return new Response('Brak połączenia z internetem i brak kopii w cache.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
  })());
});

// 4. PUSH: odbiór wiadomości, wyświetlenie powiadomienia i odświeżenie listy
self.addEventListener('push', (event) => {
  let dane = {
    tytul: 'Dziennik Podróży',
    tresc: 'Pojawiła się nowa aktualizacja Twoich podróży!',
    url: './index.html',
    tag: 'pwatravel-update'
  };

  if (event.data) {
    try {
      const json = event.data.json();
      dane = { ...dane, ...json };
    } catch {
      // DevTools wysyła zwykły tekst, a nie JSON — bez try/catch będzie błąd
      dane.tresc = event.data.text();
    }
  }

  event.waitUntil((async () => {
    await self.registration.showNotification(dane.tytul, {
      body: dane.tresc,
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag: dane.tag,
      renotify: true,
      data: { url: dane.url },
      actions: [
        { action: 'otworz', title: 'Otwórz' },
        { action: 'zamknij', title: 'Zamknij' }
      ]
    });

    // Odświeżamy listę w otwartych kartach (komputer / telefon) od razu po nadejściu pusha
    const okna = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const okno of okna) {
      okno.postMessage({ type: 'ODSWIEZ_PODROZE' });
    }
  })());
});

// 5. NOTIFICATIONCLICK: reakcja na kliknięcie w powiadomienie
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  if (event.action === 'zamknij') return;

  const docelowyUrl = new URL(
    event.notification.data?.url || './index.html',
    self.location.href
  ).href;

  event.waitUntil((async () => {
    const okna = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const otwarte = okna.find((okno) => okno.url.split('?')[0] === docelowyUrl.split('?')[0]);

    if (otwarte) {
      return otwarte.focus();
    }
    return clients.openWindow(docelowyUrl);
  })());
});