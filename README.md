# 🏓 TT Speed – tafeltennis trainingsapp

Een web-app die met de camera van je telefoon (of een opgenomen video) per slag de **balsnelheid**, het **stuitpunt** op de tafel en de **hoogte boven het net** meet. Met trainingen, records en een ranglijst.
Werkt in de browser, zonder installatie. Je kunt hem ook als app op je beginscherm zetten (PWA).

**Live:** https://djangostoutenburg.github.io/Tabletennis/

## Hoe gebruik je het?

Geen tafel bij de hand? Tik op **Demo**: een gesimuleerde bal laat zien hoe de meting werkt.


1. **Camera neerzetten** – zet je telefoon op een statief **aan de zijkant van de tafel**, ter hoogte van het net, zodat je de hele tafel in beeld hebt. Liggend (landscape) werkt het best.
2. **Camera starten** of **Video openen** (bijv. een slow-motion opname).
3. **Kalibreren** – tik op twee punten met een bekende afstand. Standaard: de twee uiteinden van de tafel (274 cm). Pas de afstand aan bij *Instellingen* als je iets anders gebruikt (bijv. de breedte: 152,5 cm).
4. Tik op **Meten** en speel!

**Alleen de cijfers zien?** Tik op het oogje rechtsboven in het beeld (*Beeld uit*). De camera blijft gewoon meten, maar je ziet alleen een groot snelheidsgetal. Bij het kalibreren komt het beeld vanzelf even terug, ook na het draaien van de telefoon, zodat je de tafel kunt aantikken. De keuze wordt onthouden.

De app toont de actuele snelheid, de piek per slag, je hoogste en gemiddelde snelheid en het aantal slagen. Een slag eindigt als de bal van richting wisselt of uit beeld gaat.

### Per slag

- **Snelheid** (km/u)
- **Stuit**: waar de bal op de tafel komt, in zones per helft: *kort* (tot 50 cm achter het net), *halflang*, of *lang* (de laatste 37 cm bij de achterlijn). Het zijaanzicht toont de baan en alle stuitpunten, en de stippen staan ook op de tafel in beeld.
- **Over het net**: hoeveel cm de onderkant van de bal boven het net ging.
- **Hoogste punt** van de boog boven de tafel.

Spin meet de app niet: dat zie je aan een gewone bal niet op een telefooncamera.

### Trainingen (tabblad *Training*)

| Training | Wat | Score |
|---|---|---|
| Vrij spelen | gewoon spelen, alles wordt gemeten | topsnelheid |
| Service-training | 15 services; goed = eerst eigen helft, dan andere helft | % goed |
| Plaatsing | 20 ballen naar een gekozen zone (kort/halflang/lang) | % raak |
| Snelheidstest | 10 slagen zo hard mogelijk | gemiddelde topsnelheid |
| Doelsnelheid (spel) | sla de gevraagde snelheid; ±3 km/u = 3 punten, ±6 = 1 | punten (max 30) |

Alleen slagen die van jou af gaan tellen mee (kies of je links of rechts in beeld staat), dus terugballen van een partner of robot niet.

### Overzicht

Spelers toevoegen en wisselen, records per onderdeel, een voortgangsgrafiek van je topsnelheid en een ranglijst van de spelers op dit toestel. Alles blijft lokaal op je toestel.

## Tips voor een goede meting

- **Oranje bal** op een donkere/blauwe achtergrond werkt het best. Een witte bal kan ook (kies *Wit* bij Balkleur), maar dan geven witte muren/kleding sneller fouten.
- **Meer fps = betere meting.** Bij 30 fps beweegt een bal van 60 km/u ruim 50 cm per frame. Neem harde slagen op als **slow-motion video** (120/240 fps) en open die via *Video openen*. Zet dan de *Slow-motion factor* (bijv. 8 voor 240 fps die op 30 fps afspeelt).
- Zet *Afspeelsnelheid* op 0,25× bij video's, zodat elk frame verwerkt wordt.
- Goed licht helpt: minder bewegingsonscherpte.
- Gebruik *Detectie tonen (debug)* om te zien wat de app als bal herkent. Ziet hij te veel? Verlaag de *Gevoeligheid*.

## Hoe werkt het?

1. **Kandidaten zoeken** – elk frame wordt verkleind naar 480 px breed. Pixels die balkleurig zijn (oranje of wit) én veranderd zijn t.o.v. het vorige frame worden gegroepeerd tot blobs.
2. **Vorm en grootte** – uit de kalibratie weet de app hoe groot een bal (4 cm) in beeld is. Blobs die te breed zijn (hand, arm, batje, shirt) vallen af. Een snelle bal wordt een veeg: lang maar smal, dat mag.
3. **Hittekaart** – plekken waar steeds opnieuw beweging is (zwaaiende arm, flikkerend licht) worden genegeerd; een bal vliegt maar één keer langs.
4. **Sporen volgen** – alle kandidaten worden tegelijk gevolgd. Alleen een spoor dat zich als vliegende bal gedraagt (snel, één richting, rechtlijnig, ≥ 15 cm) telt als bal.
5. **Snelheid** – afstand × kalibratie ÷ tijd tussen frames. De tijd komt van het videoframe zelf (`requestVideoFrameCallback`), niet van de klok. Een slag eindigt bij een richtingwissel, een ander spoor of als de bal verdwijnt.

Telefoon draaien mag tijdens het meten: de app past zich aan liggend, staand en ondersteboven aan. Per stand wordt een eigen kalibratie bewaard; draai je terug, dan komt de oude vanzelf terug. Is er voor een stand nog geen kalibratie, dan vraagt de app om opnieuw op de tafeluiteinden te tikken. Stopt het systeem de camera (bijv. na app wisselen), dan start hij vanzelf opnieuw.

Extra's voor echt gebruik: het scherm blijft aan tijdens het meten (Wake Lock), je kunt de snelheid laten **uitspreken** na elke slag, kiezen welke camera (lens) je gebruikt, en bij video's verlaagt de app automatisch de afspeelsnelheid als er frames wegvallen.

**Beperking:** de meting is 2D. Ballen die naar de camera toe of van de camera af bewegen, worden te laag gemeten. Daarom is een camera aan de zijkant (loodrecht op de tafel) belangrijk. Bij 30 fps zie je een bal van 75+ km/u maar 3–4 frames; 60 fps of slow-motion is nauwkeuriger.

### Gemeten nauwkeurigheid (testvideo's met onscherpte, ruis, compressie en storende bewegingen)

| Video | 35 km/u | 56 km/u | 78 km/u | 47 km/u |
|---|---|---|---|---|
| 30 fps, oranje | −0,1% | −1,2% | +7,1% | −0,4% |
| 60 fps, oranje | 0,0% | −0,9% | −0,7% | −0,4% |
| 60 fps, wit | 0,0% | −0,2% | −1,6% | −1,1% |

## Lokaal draaien

Camera-toegang vereist `https` of `localhost`:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## Online zetten (GitHub Pages)

1. Ga op GitHub naar **Settings → Pages**.
2. Kies bij *Source* **Deploy from a branch**, branch `claude/intelligent-meitner-y0ghrm` (of `main`), map `/ (root)`, en klik **Save**.
3. Na ±1 minuut staat de app op https://djangostoutenburg.github.io/Tabletennis/. Open die link op je telefoon; via *Delen → Zet op beginscherm* installeer je hem als app.

## Tests

```bash
node tests/tracker.test.js                 # unit tests (detectie + snelheid)
python3 tests/make_video.py /tmp/test.webm # synthetische testvideo maken
node tests/e2e.js /tmp/test.webm           # app in Chromium laten meten
python3 tests/make_realistic.py /tmp/r.webm 30 oranje  # realistische testvideo (+ r.json met echte snelheden)
node tests/e2e_real.js /tmp/r.webm         # meten en vergelijken (fout ≤ 10%)
node tests/e2e_rotate.js                   # telefoon draaien tijdens het meten (nagebootste camera)
python3 tests/make_rally.py /tmp/rally.webm 60  # rally met echte natuurkunde (+ rally.json)
node tests/e2e_rally.js /tmp/rally.webm    # stuitpunten, zones, hoogte over het net en snelheid vergelijken
```

## Bestanden

| Bestand | Inhoud |
|---|---|
| `index.html`, `style.css` | Interface |
| `app.js` | Camera, kalibratie, meetlus, weergave, tabbladen, spelers, records |
| `modes.js` | Trainingen en scores |
| `tracker.js` | `BallDetector` (kandidaten), `BallTracker` (sporen volgen) en `SpeedAnalyzer` (snelheid + slagen), `analyzeShot` (stuitpunten, zone, hoogte over het net) |
| `sw.js`, `manifest.json`, `icon.svg`, `icons/` | PWA / offline, app-icoon (PNG voor iPhone en Android, ook "maskable") |

## Ideeën voor later

- Snelheid in 3D met twee camera's of tafelhoeken-kalibratie (homografie)
- Automatische tafelherkenning voor kalibratie
- Resultaten delen
