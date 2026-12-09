// Builds the page after it has loaded, a little late, the way web apps do.
window.addEventListener('load', function () {
  setTimeout(function () {
    document.getElementById('root').innerHTML =
      '<main><h1>Today\'s menu</h1>' +
      '<p>Sourdough, baguettes, cinnamon rolls and a carrot cake. Everything on this page was put here by a script.</p>' +
      '<img src="menu.png" id="built-by-script">' +
      '<p><a href="script-only.html">See the allergy list for today\'s menu</a></p></main>';
  }, 120);
});
