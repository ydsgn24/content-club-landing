(function () {
  // Letter slides up out of the envelope pocket once, when the block scrolls
  // into view. Transform/opacity only (compositor-friendly, no layout), and
  // it starts after the letter image has loaded so the paper never slides
  // in blank. Without WAAPI / with reduced motion the block simply stays in
  // its final (Figma) state — nothing is hidden up front in CSS.
  var section = document.querySelector('.gift-certificate');
  if (!section) return;

  var letter = section.querySelector('.gift-certificate__letter');
  var paper = section.querySelector('.gift-certificate__paper');
  if (!letter || !paper) return;
  if (typeof letter.animate !== 'function' || !('IntersectionObserver' in window)) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  // How deep the letter starts inside the pocket, in the stage's 375px units.
  var START_OFFSET = 56;

  // Park the letter in the pocket right away (still off-screen at this point,
  // so nobody sees the jump), then play it out when it's actually on screen.
  var parked = letter.animate(
    [{ transform: 'translateY(' + START_OFFSET + 'px)' }],
    { duration: 0, fill: 'forwards' }
  );

  function play() {
    parked.cancel();
    letter.animate(
      [
        { transform: 'translateY(' + START_OFFSET + 'px)' },
        { transform: 'translateY(-6px)', offset: 0.75 },
        { transform: 'translateY(0)' }
      ],
      { duration: 1100, easing: 'cubic-bezier(0.25, 0.8, 0.3, 1)' }
    );
  }

  function whenPaperReady(cb) {
    if (paper.complete && paper.naturalWidth) return cb();
    paper.addEventListener('load', cb, { once: true });
    paper.addEventListener('error', cb, { once: true });
  }

  var observer = new IntersectionObserver(function (entries) {
    if (!entries[0].isIntersecting) return;
    observer.disconnect();
    whenPaperReady(play);
  }, { threshold: 0.45 });

  observer.observe(section);
})();
