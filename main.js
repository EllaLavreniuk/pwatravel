const addBtn = document.getElementById('add-trip');
const nameInput = document.getElementById('trip-name');
const notesInput = document.getElementById('trip-notes');
const list = document.getElementById('entries-list');
const statusDiv = document.getElementById('network-status');
const launchBanner = document.getElementById('launch-banner');
const installBtn = document.getElementById('btn-instaluj');
const pushBtn = document.getElementById('btn-powiadomienia');
const pushStatus = document.getElementById('push-status');

// 1. Obsługa statusu sieci
function updateNetworkStatus() {
    if (!statusDiv) return;
    if (navigator.onLine) {
        statusDiv.textContent = 'Online (Sieć dostępna)';
        statusDiv.className = 'online';
    } else {
        statusDiv.textContent = 'Offline (Brak połączenia)';
        statusDiv.className = 'offline';
    }
}
window.addEventListener('online', () => {
    updateNetworkStatus();
    synchronizujPodroze();
});
window.addEventListener('offline', updateNetworkStatus);
updateNetworkStatus();

// Synchronizacja listy podróży z serwerem (localStorage zostaje jako cache offline)
const QUEUE_KEY = 'travel-sync-queue';
let trwaSynchronizacja = false;

function pobierzKolejke() {
    return JSON.parse(localStorage.getItem(QUEUE_KEY)) || [];
}

function zapiszKolejke(kolejka) {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(kolejka));
}

function dodajDoKolejki(operacja) {
    const kolejka = pobierzKolejke();
    kolejka.push(operacja);
    zapiszKolejke(kolejka);
}

async function wyslijKolejkeOffline() {
    const kolejka = pobierzKolejke();
    if (!kolejka.length) return true;

    for (let i = 0; i < kolejka.length; i++) {
        const op = kolejka[i];
        try {
            const odp = await fetch('/api/podroze', {
                method: op.method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(op.body)
            });
            if (!odp.ok) throw new Error(`HTTP ${odp.status}`);
        } catch (err) {
            console.warn('Nie udało się wysłać kolejki offline:', err);
            zapiszKolejke(kolejka.slice(i));
            return false;
        }
    }

    zapiszKolejke([]);
    return true;
}

// Synchronizacja listy podróży z serwerem (najpierw wysyłamy zaległe zmiany offline)
async function synchronizujPodroze() {
    if (!navigator.onLine || trwaSynchronizacja) return;
    trwaSynchronizacja = true;
    try {
        const wyslano = await wyslijKolejkeOffline();
        if (!wyslano) return;

        const odp = await fetch('/api/podroze', { cache: 'no-store' });
        if (!odp.ok) return;
        const dane = await odp.json();
        if (Array.isArray(dane)) {
            localStorage.setItem('travel-entries', JSON.stringify(dane));
            loadEntries();
        }
    } catch (err) {
        console.warn('Brak połączenia z serwerem – używam danych offline:', err);
    } finally {
        trwaSynchronizacja = false;
    }
}

async function dodajPodrozNaSerwer(wpis) {
    if (!navigator.onLine) {
        dodajDoKolejki({ method: 'POST', body: wpis });
        return;
    }
    try {
        const odp = await fetch('/api/podroze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(wpis)
        });
        if (!odp.ok) throw new Error(`HTTP ${odp.status}`);
    } catch (err) {
        console.warn('Zapisano do kolejki offline (POST):', err);
        dodajDoKolejki({ method: 'POST', body: wpis });
    }
}

async function zmienStatusNaSerwerze(id, completed) {
    const body = { id, completed };
    if (!navigator.onLine) {
        dodajDoKolejki({ method: 'PATCH', body });
        return;
    }
    try {
        const odp = await fetch('/api/podroze', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (!odp.ok) throw new Error(`HTTP ${odp.status}`);
    } catch (err) {
        console.warn('Zapisano do kolejki offline (PATCH):', err);
        dodajDoKolejki({ method: 'PATCH', body });
    }
}

// 2. Ładowanie i wyświetlanie wpisów
function loadEntries() {
    let entries = JSON.parse(localStorage.getItem('travel-entries')) || [];

    let dataUpdated = false;
    entries = entries.map(entry => {
        if (!entry.id) {
            entry.id = Date.now() + Math.random();
            entry.completed = false;
            dataUpdated = true;
        }
        return entry;
    });
    if (dataUpdated) {
        localStorage.setItem('travel-entries', JSON.stringify(entries));
    }

    list.innerHTML = '';

    const activeEntries = entries.filter(entry => !entry.completed);

    activeEntries.forEach(entry => {
        const div = document.createElement('div');
        div.className = 'entry';

        div.innerHTML = `
            <label style="display: flex; align-items: center; gap: 10px; cursor: pointer; width: 100%;">
                <input type="checkbox" class="entry-checkbox" data-id="${entry.id}">
                <div class="entry-content">
                    <h3 style="margin: 0 0 5px 0;">${entry.name}</h3>
                    <p style="margin: 0;">${entry.notes}</p>
                </div>
            </label>
        `;
        list.appendChild(div);
    });

    // 3. Nasłuchiwacz zdarzeń dla checkboxów
    document.querySelectorAll('.entry-checkbox').forEach(checkbox => {
        checkbox.addEventListener('change', async (e) => {
            const currentEntries = JSON.parse(localStorage.getItem('travel-entries')) || [];
            const entryId = Number(e.target.getAttribute('data-id'));
            const entryIndex = currentEntries.findIndex(t => t.id === entryId);

            if (entryIndex > -1) {
                const nazwaPodrozy = currentEntries[entryIndex].name;
                const czyZakonczona = e.target.checked;
                currentEntries[entryIndex].completed = czyZakonczona;
                localStorage.setItem('travel-entries', JSON.stringify(currentEntries));

                setTimeout(() => {
                    loadEntries();
                }, 300);

                // Najpierw zapis na serwerze, potem push (żeby drugie urządzenie pobrało aktualny stan)
                await zmienStatusNaSerwerze(entryId, czyZakonczona);

                if (czyZakonczona) {
                    await wyslijPushNaSerwer({
                        tytul: 'Podróż zakończona! ✈️',
                        tresc: `${nazwaPodrozy} przeniesiono do historii.`,
                        url: './completed.html',
                        tag: 'zakonczona-podroz'
                    });
                }
            }
        });
    });
}

// 4. Dodawanie nowego wpisu + zapis na serwerze + push
if (addBtn) {
    addBtn.addEventListener('click', async () => {
        const name = nameInput.value.trim();
        const notes = notesInput.value.trim();

        if (name !== '' && notes !== '') {
            const entries = JSON.parse(localStorage.getItem('travel-entries')) || [];
            const nowyWpis = {
                id: Date.now(),
                name: name,
                notes: notes,
                completed: false
            };

            entries.push(nowyWpis);
            localStorage.setItem('travel-entries', JSON.stringify(entries));

            nameInput.value = '';
            notesInput.value = '';

            loadEntries();

            await dodajPodrozNaSerwer(nowyWpis);
            await wyslijPushNaSerwer({
                tytul: 'Nowa podróż w planach!',
                tresc: `${name} – ${notes}`,
                url: './index.html',
                tag: 'nowa-podroz'
            });
        }
    });
}

// Najpierw błyskawiczny render z localStorage, potem świeże dane z serwera
loadEntries();
synchronizujPodroze();

// Automatyczne odświeżanie po powrocie do aplikacji lub po odebraniu pusha
window.addEventListener('focus', synchronizujPodroze);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) synchronizujPodroze();
});

// 5. Rejestracja Service Workera
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' })
        .then((reg) => {
            console.log('Service Worker zarejestrowany', reg.scope);
            return odswiezStanPush();
        })
        .catch((err) => {
            console.error('Błąd rejestracji SW:', err);
            pokazStatusPush(`Błąd SW: ${err.message}`);
        });

    navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'ODSWIEZ_PODROZE') {
            synchronizujPodroze();
        }
    });
}

// 6. Obsługa parametrów uruchomienia (PWA, skróty, share_target)
function handleLaunchParams() {
    const params = new URLSearchParams(window.location.search);
    const source = params.get('source');
    const akcja = params.get('akcja');

    const sharedTitle = params.get('tytul');
    const sharedText = params.get('tekst');
    const sharedUrl = params.get('adres');

    if (sharedTitle || sharedText || sharedUrl) {
        if (nameInput && sharedTitle) nameInput.value = sharedTitle;
        if (notesInput) {
            notesInput.value = [sharedText, sharedUrl].filter(Boolean).join('\n');
        }
        if (launchBanner) {
            launchBanner.textContent = 'Wypełniono formularz danymi z menu „Udostępnij”.';
            launchBanner.hidden = false;
        }
    } else if (launchBanner && source === 'pwa') {
        launchBanner.textContent = 'Uruchomiono jako zainstalowaną aplikację (PWA).';
        launchBanner.hidden = false;
    } else if (launchBanner && source === 'skrot') {
        launchBanner.textContent = 'Uruchomiono ze skrótu: Nowa podróż.';
        launchBanner.hidden = false;
    }

    if (akcja === 'nowa' && nameInput) {
        nameInput.focus();
    }
}
handleLaunchParams();

// 7. Własny przycisk instalacji (beforeinstallprompt)
let deferredPrompt = null;

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (installBtn) installBtn.hidden = false;
});

if (installBtn) {
    installBtn.addEventListener('click', async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        console.log('Wynik instalacji:', outcome);
        deferredPrompt = null;
        installBtn.hidden = true;
    });
}

window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    if (installBtn) installBtn.hidden = true;
});

// 8. Push API + VAPID + komunikacja z serwerem
function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    return Uint8Array.from([...rawData].map((char) => char.charCodeAt(0)));
}

function pokazStatusPush(tekst) {
    if (!pushStatus) return;
    pushStatus.textContent = tekst;
    pushStatus.hidden = !tekst;
}

async function pobierzAktywnaSubskrypcje() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg || !reg.active) return null;
    return reg.pushManager.getSubscription();
}

async function czekajNaSW(timeoutMs = 5000) {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) {
        await navigator.serviceWorker.register('./sw.js', { scope: './' });
    }
    return Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, reject) =>
            setTimeout(
                () => reject(new Error('Service Worker nie jest aktywny (sprawdź 404 w terminalu)')),
                timeoutMs
            )
        )
    ]);
}

async function wyslijPushNaSerwer(dane) {
    if (!navigator.onLine) return;
    try {
        const sub = await pobierzAktywnaSubskrypcje();
        await fetch('/api/powiadom', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ...dane,
                nadawcaEndpoint: sub ? sub.endpoint : null
            })
        });
    } catch (err) {
        console.warn('Nie udało się wysłać push przez serwer:', err);
    }
}

async function odswiezStanPush() {
    if (!pushBtn) return;

    if (!('Notification' in window) || !('PushManager' in window)) {
        pushBtn.disabled = true;
        pushBtn.textContent = 'Push nieobsługiwany';
        pokazStatusPush('Otwórz w Chrome/Safari. Na iPhone dodaj najpierw aplikację do ekranu głównego.');
        return;
    }

    if (Notification.permission === 'denied') {
        pushBtn.disabled = true;
        pushBtn.textContent = '🔕 Powiadomienia zablokowane';
        pokazStatusPush('Odblokuj powiadomienia w ustawieniach witryny w przeglądarce.');
        return;
    }

    const sub = await pobierzAktywnaSubskrypcje();
    if (sub) {
        pushBtn.textContent = '🔕 Wyłącz powiadomienia';
        pokazStatusPush('Subskrypcja push aktywna.');
        fetch('/api/subskrypcje', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(sub)
        }).catch(() => {});
    } else {
        pushBtn.textContent = '🔔 Włącz powiadomienia';
        pokazStatusPush('');
    }
}

async function subskrybujPush(reg) {
    const odpKlucz = await fetch('/api/klucz-publiczny');
    if (!odpKlucz.ok) throw new Error(`Błąd klucza (HTTP ${odpKlucz.status})`);
    const { klucz } = await odpKlucz.json();

    const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(klucz)
    });

    const odpSub = await fetch('/api/subskrypcje', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sub)
    });
    if (!odpSub.ok) throw new Error(`Błąd zapisu subskrypcji (HTTP ${odpSub.status})`);

    await odswiezStanPush();
}

async function wypiszPush(sub) {
    await fetch('/api/subskrypcje', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint })
    });
    await sub.unsubscribe();
    await odswiezStanPush();
}

if (pushBtn) {
    pushBtn.addEventListener('click', async () => {
        try {
            if (!('Notification' in window) || !('PushManager' in window)) {
                pokazStatusPush('Brak wsparcia Push (na iOS dodaj najpierw stronę do ekranu głównego).');
                return;
            }

            pokazStatusPush('Przetwarzanie...');

            if (Notification.permission === 'default') {
                const zgoda = await Notification.requestPermission();
                if (zgoda !== 'granted') {
                    await odswiezStanPush();
                    return;
                }
            } else if (Notification.permission === 'denied') {
                await odswiezStanPush();
                return;
            }

            const reg = await czekajNaSW();
            const sub = await reg.pushManager.getSubscription();

            if (sub) {
                await wypiszPush(sub);
            } else {
                await subskrybujPush(reg);
            }
        } catch (err) {
            console.error('Błąd subskrypcji push:', err);
            pokazStatusPush(`Błąd: ${err.message}`);
        }
    });
}