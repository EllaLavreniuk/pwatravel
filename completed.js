document.addEventListener('DOMContentLoaded', () => {
    const launchBanner = document.getElementById('launch-banner');
    const params = new URLSearchParams(window.location.search);
    if (launchBanner && params.get('source') === 'skrot') {
        launchBanner.textContent = 'Uruchomiono ze skrótu: Odbyte podróże.';
        launchBanner.hidden = false;
    }

    const completedList = document.getElementById('completed-list');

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
                loadCompletedEntries();
            }
        } catch (err) {
            console.warn('Brak połączenia z serwerem – używam danych offline:', err);
        } finally {
            trwaSynchronizacja = false;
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
                keepalive: true,
                body: JSON.stringify(body)
            });
            if (!odp.ok) throw new Error(`HTTP ${odp.status}`);
        } catch (err) {
            console.warn('Zapisano do kolejki offline (PATCH):', err);
            dodajDoKolejki({ method: 'PATCH', body });
        }
    }

    async function wyslijPushNaSerwer(dane) {
        if (!navigator.onLine) return;
        try {
            let nadawcaEndpoint = null;
            if ('serviceWorker' in navigator && 'PushManager' in window) {
                const reg = await navigator.serviceWorker.getRegistration();
                if (reg && reg.active) {
                    const sub = await reg.pushManager.getSubscription();
                    if (sub) nadawcaEndpoint = sub.endpoint;
                }
            }

            await fetch('/api/powiadom', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                keepalive: true,
                body: JSON.stringify({
                    ...dane,
                    nadawcaEndpoint
                })
            });
        } catch (err) {
            console.warn('Nie udało się wysłać push przez serwer:', err);
        }
    }

    function loadCompletedEntries() {
        let entries = JSON.parse(localStorage.getItem('travel-entries')) || [];

        completedList.innerHTML = '';

        const completedEntries = entries.filter(entry => entry.completed);

        if (completedEntries.length === 0) {
            completedList.innerHTML = '<p style="text-align:center; color:#777; margin-top: 20px;">Brak odbytych podróży.</p>';
            return;
        }

        completedEntries.forEach(entry => {
            const div = document.createElement('div');
            div.className = 'entry';

            div.innerHTML = `
                <label style="display: flex; align-items: center; gap: 10px; cursor: pointer; width: 100%; opacity: 0.7;">
                    <input type="checkbox" class="entry-checkbox" data-id="${entry.id}" checked>
                    <div class="entry-content" style="text-decoration: line-through;">
                        <h3 style="margin: 0 0 5px 0;">${entry.name}</h3>
                        <p style="margin: 0;">${entry.notes}</p>
                    </div>
                </label>
            `;
            completedList.appendChild(div);
        });

        document.querySelectorAll('.entry-checkbox').forEach(checkbox => {
            checkbox.addEventListener('change', async (e) => {
                const currentEntries = JSON.parse(localStorage.getItem('travel-entries')) || [];
                const entryId = e.target.getAttribute('data-id');
                const entryIndex = currentEntries.findIndex(t => String(t.id) === String(entryId));

                if (entryIndex > -1) {
                    const nazwaPodrozy = currentEntries[entryIndex].name;
                    const czyZakonczona = e.target.checked;
                    currentEntries[entryIndex].completed = czyZakonczona;
                    localStorage.setItem('travel-entries', JSON.stringify(currentEntries));

                    // Najpierw zapisujemy zmianę na serwerze, potem odświeżamy listę
                    await zmienStatusNaSerwerze(currentEntries[entryIndex].id, czyZakonczona);
                    loadCompletedEntries();

                    if (!czyZakonczona) {
                        await wyslijPushNaSerwer({
                            tytul: 'Podróż wróciła do planów!',
                            tresc: `${nazwaPodrozy} została przywrócona do aktywnych wyjazdów.`,
                            url: './index.html',
                            tag: 'przywrocona-podroz'
                        });
                    }
                }
            });
        });
    }

    loadCompletedEntries();
    synchronizujPodroze();

    window.addEventListener('online', synchronizujPodroze);
    window.addEventListener('focus', synchronizujPodroze);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) synchronizujPodroze();
    });

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data?.type === 'ODSWIEZ_PODROZE') {
                synchronizujPodroze();
            }
        });
    }
});