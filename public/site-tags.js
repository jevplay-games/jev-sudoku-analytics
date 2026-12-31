// Google Tag Manager loader. CONTAINER_ID is the only configuration value. See docs/GOOGLE-ANALYTICS.md.
// A classic script in <head>: the consent defaults are set and the page address is cleaned before Google's code loads.
(() => {
  const CONTAINER_ID = 'GTM-PK3C7KPB';
  const here = new URL(location.href);
  // Only the live site. Localhost, copies and the Discord Activity (its address carries Discord identifiers) load nothing.
  if (here.hostname !== 'sudoku.jevplay.games' || here.searchParams.has('frame_id')) return;

  const dataLayer = (window.dataLayer = window.dataLayer || []);
  function gtag() { dataLayer.push(arguments); }
  const ads = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
  gtag('consent', 'default', { ...ads, analytics_storage: 'granted' });
  // The 27 EU states, Iceland, Liechtenstein, Norway, the UK and Switzerland.
  gtag('consent', 'default', { ...ads, analytics_storage: 'denied', region: ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'GB', 'CH'] });

  // Launch links carry a one-time ticket in the fragment, and sign-in returns there, so only the path and campaign parameters are reported.
  const campaign = new URLSearchParams([...here.searchParams].filter(([key]) => key.startsWith('utm_'))).toString();
  const page_location = here.origin + here.pathname + (campaign && '?' + campaign);
  let page_referrer = '';
  try {
    const from = new URL(document.referrer);
    page_referrer = from.origin === here.origin ? from.origin + from.pathname : from.origin;
  } catch { /* No referrer. */ }
  // Given twice: the container reads the data layer keys, but the first hit of this stream only honors gtag('set').
  gtag('set', { page_location, page_referrer });
  dataLayer.push({ page_location, page_referrer });

  dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtm.js?id=${CONTAINER_ID}`;
  document.head.append(script);
})();
