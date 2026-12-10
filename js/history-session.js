/* The History page opens in a new tab from an app's header, with the role and name in its address.
 * If this tab has no login of its own, use those (without recording a new login), so the header shows who it is for. */
(function () {
  const q = new URLSearchParams(location.search), HUB = window.SAARTHI_HUB;
  if (!HUB.session() && q.get('role')) {
    sessionStorage.setItem('saarthi-session-v1', JSON.stringify({ role: q.get('role'), name: q.get('name') || '', area: q.get('area') || '', id: `${q.get('role')}-history` }));
  }
  if (!HUB.session()) location.replace('index.html');
})();
