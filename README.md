# Roadfolio

Roadfolio is a personal road exploration atlas. This first milestone is an
interactive online street map centred on Ottawa, Ontario. It runs in the
browser and can be installed as a standalone web app.

## Develop on the Linux VM

Use Node.js 24 LTS with its bundled npm. Run these commands from the checkout:

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. To test the map from Windows or a phone on the
same LAN, start Vite with an external listener:

```sh
npm run dev -- --host 0.0.0.0
```

Open `http://<VM-LAN-IP>:5173` on the other device, using the port Vite prints.
With bridged networking, use the VM's LAN address. With VirtualBox NAT
(typically a guest address of `10.0.2.15`), add a
[TCP port forwarding rule][virtualbox-nat] from host port 5173 to guest port
5173. Use the Windows host's LAN address on the phone and bind the host rule
to that interface. The VM and host firewalls need to allow access from the
test devices.

Try mouse drag and wheel zoom on Windows and swipe and pinch on the phone.
Zoom out to the world and back in far enough to read Ottawa street names. The
browser's Console and Network panels show JavaScript errors and map requests.

## Place search

Type at least three characters in the search box and select a match to show its
name on the map. Click the search box again to revisit up to five recent
selections stored in your browser. Use **×** to clear the field and map
selection. Search uses
[Photon's public service][photon] and sends the query directly from the browser.
Photon searches OpenStreetMap data and permits reasonable use of
its public endpoint, with throttling for heavy use and no uptime guarantee.
Place search requires an internet connection.

Select a road result to highlight the mapped corridor in blue and fit it on
screen. Search and map taps use the same road identities. Numbered routes use
OpenStreetMap route relations where available. Other roads use connected ways
with the same route reference or name, so separate roads can share a name.
Geometry retains mapped gaps, and unnamed ways need route membership or
another reliable identity to be grouped.

For Ontario county routes, include the county name and road number, for example
`Renfrew County Road 515`. The lookup uses the county's route network so the
same number in a different county can resolve to a different road.

Roadfolio checks OpenStreetMap for complete road names and aliases near the
map while Photon searches. General autocomplete favours results near the map
centre. When Photon is slow or misses a nearby match, the browser can query
[Natural Resources Canada's Geolocator][canadian-geolocator] for Canadian place
names and Overpass for names beginning with the typed text in a small area.
Searches accept common abbreviations such as `Rte` and can find former road
names that are mapped.

Road suggestions use the atlas's road identity lookup when needed. The atlas
server obtains the geometry when you select a result, from [Dresel's Overpass service] for
Canada and the US and from [Private.coffee's Overpass service] elsewhere.
These public services can be slow or unavailable when busy. Clear the search
or select another result to remove the highlight.

## Add and correct roads

- Choose **Add road** and use **Points** to place and drag vertices or
  **Freehand** to trace a line. In freehand mode, use **Pan map** to move
  between strokes. Select **Done** to add details and save. A new road
  defaults to paved, open, public, and suitable for a standard car.
- Tap a road to open its editor. Tap another road to switch, with confirmation
  if there are unsaved changes. When several roads are under the tap, hover
  over or focus a choice to preview it. On touchscreens, tap a choice to
  preview it. Then choose **Edit selected road**. If the basemap combines
  several roads at a lower zoom, zoom in for more precise selection.
- Apply details to **Whole road**, or choose **Add segment** and tap two
  positions on a continuous part of the highlighted road. A custom segment
  can cross source way boundaries. Later segments take precedence for any
  overlapping fields. After changing a road's shape, review the saved segment
  endpoints before saving.

The preview and development server both serve the shared atlas API on the
app's address. Roads and corrections are stored in
`exploration-data/roads.sqlite` on the VM, outside Git. Refresh on your other
device to see changes. While the VM is unreachable, the open editor keeps its
draft available for retry. Use this preview on a trusted network because it
grants atlas access to devices that can reach it.

Existing way-level corrections remain applied to their original stretches.
When editing one of those roads, earlier custom segments are carried into
the whole-road editor. A merged basemap line or label can still appear
underneath corrected roads at lower zooms.

## Build and test installation

```sh
npm run build
npm run preview
```

The build type-checks the app and produces static files in `dist/`. The
preview serves these files locally. Use the built app to test caching. The
development server leaves the service worker disabled to keep edits visible
immediately. On a desktop browser on the VM, the loopback preview is a secure
context and can be used to inspect the manifest, service worker, and caches.

For phone installation and offline startup, open the preview over HTTPS with a
certificate the phone trusts. One option on a private LAN is [mkcert]. Generate
a certificate for the address the phone will actually open:

```sh
mkdir -p private
VM_IP=192.168.1.10 # Replace with the VM or forwarding host address.
mkcert -cert-file private/roadfolio.pem -key-file private/roadfolio.key "$VM_IP"
ROADFOLIO_TLS_CERT=private/roadfolio.pem ROADFOLIO_TLS_KEY=private/roadfolio.key \
  npm run preview -- --host 0.0.0.0 --strictPort
```

Install and trust mkcert's public root certificate (`rootCA.pem`) on the
phone as described in its [mobile instructions][mkcert-mobile]. Keep both
private keys on the VM. Under VirtualBox NAT, forward TCP port 4173 as well
and use the Windows host's LAN address for both the certificate and the URL.
Open `https://<VM_IP>:4173` on the phone. A temporary HTTPS tunnel to the HTTP
preview is another option if LAN HTTPS is unavailable.

- In [Chrome on Android][android-install], open the browser menu and choose the
  app install action.
- In [Safari on iPhone][iphone-install], use **Add to Home Screen** and enable
  **Open as Web App** where that switch is available.
- Launch Roadfolio from the new icon. Confirm that it opens without the browser
  address bar and that you can use the map while online. Give the shell time to
  cache on the first online launch, then fully close Roadfolio, enable airplane
  mode, and reopen it. The app should show its offline message.

The service worker caches the app shell, including its JavaScript, styles,
manifest, and icons. The base map is fetched online. If a rebuilt preview keeps
showing a previous version, close every open Roadfolio tab and app window at
that address, then reopen it so the waiting service worker can take over.

## Map data and credit

[MapLibre GL JS] renders the [OpenFreeMap] Liberty style and vector tiles
directly in the browser. From zoom level 8, Roadfolio also labels protected
areas whose names are available in those tiles. Map setup and the style URL
live in `src/map.ts`.
OpenFreeMap permits embedding its public service in websites and apps. The
public service has no usage fee, registration, or API key and has no uptime
guarantee. Geographic detail and freshness depend on the underlying dataset
and style. The [service terms][ofm-terms] govern use of the public endpoint.

Roadfolio leaves MapLibre's attribution control enabled to display the
provider's credit for OpenMapTiles and OpenStreetMap. The underlying
OpenStreetMap data is licensed under the [Open Database License][osm-license].

The floating toolbar keeps **Terrain**, **Layers**, and **Add road** within
reach. **Layers** opens the road legend, filters, and land-cover controls.
Tap the Roadfolio mark to hide or show the search bar.
Its badge counts active road filters when the panel is closed. Burgundy dashes
mark no public access, a solid red line marks closures, and short purple
dashes mark a specialized vehicle requirement.
Each checkbox filters the corresponding roads. Roadfolio uses tile access
tags and saved atlas corrections for these markings. Wider lines distinguish
major highways, and selected roads use a cobalt line with a light outline.

Highway shields use route numbers and network tags from the tiles. Roadfolio
uses Liberty's US Highway sprites and bundles artwork from
[OpenStreetMap Americana][shield-art] under [CC0 1.0][shield-license] for
supported Canadian, US Interstate, and US state systems. Other numbered routes use a neutral
shield.

Land-cover colours appear in both views. The **Terrain** toggle adds
multidirectional hill shading and a subtle elevation tint. A regional relief
layer brings out broad landforms and adds mid-scale contrast in rugged areas.
Live hillshade supplies fine detail at every zoom. Terrain also labels selected
physical regions of eastern Canada and New England, drawing on
[Natural Resources Canada’s physiographic regions] for the Canadian regions.
**Contours** adds elevation lines and labels in meters and starts off on
each page load. Roadfolio fetches elevation
tiles from [Mapterhorn] and generates contours in a browser worker using
`maplibre-contour`. The public elevation endpoint may be used in accordance with
the original data licenses. The map links to the [elevation source credits][mapterhorn-attribution].
Coverage and detail vary by location and zoom. Roadfolio remembers whether
Terrain is enabled.

### Regional terrain relief

The generated layer covers eastern Canada and New England, from 85°W to 55°W
and 40.5°N to 62°N, including the Torngat Mountains. It uses 512-pixel WebP
tiles at zooms 4–8 and fades out by zoom 10.8. The live elevation tiles
supply hillshade and tint at every scale, including outside the region and
when the generated layer is absent. WorldCover and the basemap supply
land-cover classes and shorelines.

To regenerate the layer, use Python 3.11 or later with the environment under
**Regional WorldCover land cover** and the [Protomaps PMTiles CLI]. The extract
includes a one-degree buffer for the elevation filters.

```sh
private/worldcover-venv/bin/pip install pmtiles==3.8.1 scipy==1.16.3
pmtiles extract https://download.mapterhorn.com/planet.pmtiles private/eastern-dem.pmtiles \
  --bbox=-86,39.5,-54,63 --maxzoom=8
private/worldcover-venv/bin/python scripts/build-terrain-relief.py private/eastern-dem.pmtiles
```

On the development VM, the default build took about 89 seconds after
extracting the elevation data and produced 822 tiles (about 8.5 MiB of WebP
data). Use `--bounds`, `--minzoom`, and `--maxzoom` to build other regions.
It publishes versioned XYZ tiles and a manifest under `public/terrain-relief/`,
outside Git and the PWA shell cache. These files can be served with the app
and packaged independently for future regional downloads.

### Regional WorldCover land cover

Roadfolio can supplement OpenFreeMap polygons with [ESA WorldCover 2021].
The initial region covers Québec and surrounding driving areas, including
eastern Ontario, New England, and New Brunswick. Its bounds are 85°W to 55°W
and 41°N to 63°N. WorldCover is a dated satellite-derived classification.
No-data and water pixels are transparent, so the basemap supplies shorelines.

Generate the tiles once before starting the development server or building
a preview. The generator uses Python 3 with venv and pip support and reads
only the source raster tiles and overviews it needs from ESA's public bucket.

```sh
python3 -m venv private/worldcover-venv
private/worldcover-venv/bin/pip install rasterio==1.4.4 numpy==2.3.5 Pillow==12.0.0
private/worldcover-venv/bin/python scripts/build-worldcover.py
```

Use `--bounds WEST SOUTH EAST NORTH` to expand or move the coverage and
`--minzoom` or `--maxzoom` to tune detail and storage. The script publishes
a versioned XYZ tile tree and its manifest under `public/land-cover/`,
outside Git. Vite serves the files directly and copies them to `dist/`
for preview. The production build excludes these tiles from the app shell
cache. A future regional download can enumerate the same versioned
tile URLs and store the selected area explicitly.

On the development VM, the zoom 4–9 build produced 3,110 tiles at 512 pixels
per tile in 63 seconds. The 67 MiB of PNG data occupies 76 MiB on disk before
the preview copy. The manifest points to the active version, and generation
records per-zoom counts and byte sizes in its `build-stats.json`. Larger
regions can use a lower maximum zoom to keep the build's memory use bounded.

In a 1198 × 753 Firefox viewport on the VM, two new regional views loaded
six WorldCover tiles each, transferring 284–317 KiB of PNG data. A repeated
pan and zoom with Terrain enabled took a median of about 40 ms per frame with
WorldCover visible and 34 ms with it hidden. These are local measurements
from the same style and camera movement.

The map links to the WorldCover credits when using this layer. WorldCover
is licensed under CC BY 4.0. © ESA WorldCover project 2021 / Contains modified
Copernicus Sentinel data (2021) processed by ESA WorldCover consortium.
[ESA data and attribution]

## Kilometre-marker search

Enter a road name, open **Km**, and select **At** for a single point or
**Range** for start and end points. For example, search for `Chemin du Baskatong`
with a range from 10 to 13.5. Select the matching road to pin the point or
highlight the requested stretch. Set the filter to **Off** for regular search.
The search uses OpenStreetMap road geometry and mapped markers through Overpass.
For the Ferme-Neuve approach to Montagne du Diable, it also uses the park's
[published map][baskatong-map] and [directions][baskatong-directions] to locate
km 10 approximately and km 16 at the Windigo junction.

Estimates follow the mapped road between known references and are marked on the
map. Search coverage depends on the route and available markers. Where a route
or its numbering is ambiguous, Roadfolio reports that it cannot resolve it.

[MapLibre GL JS]: https://maplibre.org/maplibre-gl-js/docs/
[OpenFreeMap]: https://openfreemap.org/
[shield-art]: https://github.com/osm-americana/openstreetmap-americana/tree/30f4ac9cbec1a36b2135ee31aa1fb3357e7131e4/icons
[shield-license]: https://github.com/osm-americana/openstreetmap-americana/blob/30f4ac9cbec1a36b2135ee31aa1fb3357e7131e4/LICENSE
[Mapterhorn]: https://mapterhorn.com/faq/
[Natural Resources Canada’s physiographic regions]: https://open.canada.ca/data/dataset/a3dfbaf4-1b20-4061-aa0a-e7a79953f52d
[Protomaps PMTiles CLI]: https://docs.protomaps.com/pmtiles/cli
[ESA WorldCover 2021]: https://doi.org/10.5281/zenodo.7254221
[ESA data and attribution]: https://esa-worldcover.org/en/data-access#license
[mapterhorn-attribution]: https://mapterhorn.com/attribution/
[baskatong-map]: https://www.parcmontagnedudiable.com/wp-content/uploads/2016/12/carte_pedestre.pdf
[baskatong-directions]: https://www.parcmontagnedudiable.com/en/getting-there/
[photon]: https://github.com/komoot/photon#demo-server
[canadian-geolocator]: https://natural-resources.canada.ca/maps-tools-publications/satellite-elevation-air-photos/geolocation-service
[Dresel's Overpass service]: https://ovp.dresel.systems/en/
[Private.coffee's Overpass service]: https://overpass.private.coffee/
[ofm-terms]: https://openfreemap.org/tos/
[osm-license]: https://www.openstreetmap.org/copyright
[mkcert]: https://github.com/FiloSottile/mkcert
[mkcert-mobile]: https://github.com/FiloSottile/mkcert#mobile-devices
[virtualbox-nat]: https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/networkingdetails.html
[android-install]: https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid
[iphone-install]: https://support.apple.com/guide/iphone/iphea86e5236/ios
