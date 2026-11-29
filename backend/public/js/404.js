// Behaviour for 404.html: the card's cursor-following glow and its 3D tilt.
// (A separate file: the site's security policy blocks inline scripts.)
/* Cursor-following glow on the card */
(function () {
  function attachGlow(container) {
    function update(x, y) {
      var rect = container.getBoundingClientRect();
      container.style.setProperty('--mx', (x - rect.left) + 'px');
      container.style.setProperty('--my', (y - rect.top) + 'px');
    }
    container.addEventListener('mousemove', function (e) { update(e.clientX, e.clientY); });
    container.addEventListener('pointerdown', function (e) { update(e.clientX, e.clientY); });
    container.addEventListener('touchmove', function (e) {
      var t = e.touches[0];
      if (t) update(t.clientX, t.clientY);
    }, { passive: true });
  }
  document.querySelectorAll('.js-interactive-container').forEach(attachGlow);
})();

/* 3D tilt: the card leans toward the cursor or finger, and leans with scroll speed */
(function () {
  'use strict';

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  var SELECTOR = '.error-card';
  var MAX_TILT = 13;          // pointer tilt, degrees
  var LIFT_PX = 12;           // max translateZ on pointer tilt
  var PERSPECTIVE = 900;      // px
  var SNAP_EASE = '0.55s cubic-bezier(0.22, 0.8, 0.28, 1)';
  var MOVE_EASE = '0.10s ease-out';
  var SCROLL_MAX_TILT = 14;
  var SCROLL_MAX_VEL = 1800;
  var SCROLL_DECAY = 0.88;

  var cards = [];
  var lastScrollY = window.scrollY;
  var lastTime = performance.now();
  var scrollVel = 0;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function applyTransform(card, rx, ry, rz, lift) {
    card.el.style.transition = 'transform ' + MOVE_EASE + ', box-shadow ' + MOVE_EASE;
    card.el.style.transform =
      'perspective(' + PERSPECTIVE + 'px) rotateX(' + rx + 'deg) rotateY(' + ry + 'deg) rotateZ(' + rz + 'deg) translateZ(' + lift + 'px)';
    card.el.style.boxShadow =
      '0 ' + (14 + lift) + 'px ' + (36 + lift * 2) + 'px -16px rgba(0,0,0,' + (0.35 + lift * 0.016) + ')';
  }

  function snapReset(card) {
    card.el.style.transition = 'transform ' + SNAP_EASE + ', box-shadow ' + SNAP_EASE;
    card.el.style.transform = 'perspective(900px) rotateX(0deg) rotateY(0deg) rotateZ(0deg) translateZ(0px)';
    card.el.style.boxShadow = '';

    clearTimeout(card.resetTimer);
    card.resetTimer = setTimeout(function () {
      if (!card.pointerActive && Math.abs(card.scrollTilt) < 0.05) {
        card.el.style.transition = '';
        card.el.style.transform = '';
      }
    }, 600);
  }

  function pointerTilt(card, clientX, clientY) {
    var rect = card.el.getBoundingClientRect();
    var nx = ((clientX - rect.left) / rect.width - 0.5) * 2;
    var ny = ((clientY - rect.top) / rect.height - 0.5) * 2;
    var rx = -ny * MAX_TILT;
    var ry = nx * MAX_TILT;
    var lift = LIFT_PX * Math.min(Math.sqrt(nx * nx + ny * ny), 1);
    applyTransform(card, rx + card.scrollTilt * 0.4, ry, 0, lift);
  }

  function tick(now) {
    var dt = Math.max(now - lastTime, 1);
    lastTime = now;
    var sy = window.scrollY;
    var rawV = (sy - lastScrollY) / dt * 1000;
    lastScrollY = sy;
    scrollVel = scrollVel * 0.7 + rawV * 0.3;
    var tiltAngle = clamp(scrollVel / SCROLL_MAX_VEL, -1, 1) * SCROLL_MAX_TILT;

    cards.forEach(function (card) {
      if (!card.readyForTilt) return;

      if (Math.abs(tiltAngle) < 0.3) {
        card.scrollTilt *= SCROLL_DECAY;
        if (Math.abs(card.scrollTilt) < 0.05) card.scrollTilt = 0;
      } else {
        var rect = card.el.getBoundingClientRect();
        if (rect.bottom > 0 && rect.top < window.innerHeight) {
          var centre = (rect.top + rect.bottom) / 2 / window.innerHeight;
          var weight = 1 - Math.abs(centre - 0.5) * 1.4;
          card.scrollTilt = tiltAngle * Math.max(weight, 0.15);
        }
      }

      if (!card.pointerActive) {
        if (Math.abs(card.scrollTilt) > 0.05) {
          applyTransform(card, card.scrollTilt, 0, 0, Math.abs(card.scrollTilt) * 0.5);
          card.needsSnap = true;
        } else if (card.needsSnap) {
          card.needsSnap = false;
          snapReset(card);
        }
      } else {
        card.needsSnap = true;
      }
    });

    requestAnimationFrame(tick);
  }

  function attachCard(el) {
    var card = { el: el, pointerActive: false, scrollTilt: 0, readyForTilt: false, needsSnap: false, resetTimer: null };
    cards.push(card);

    /* Wait for the entrance animation to finish before the tilt takes over the transform */
    var enable = function () { card.readyForTilt = true; };
    el.addEventListener('animationend', enable, { once: true });
    setTimeout(enable, 1200);

    el.addEventListener('mousemove', function (e) {
      if (!card.readyForTilt) return;
      card.pointerActive = true;
      pointerTilt(card, e.clientX, e.clientY);
    });
    el.addEventListener('mouseleave', function () {
      card.pointerActive = false;
      card.needsSnap = true;
    });

    el.addEventListener('touchstart', function (e) {
      if (!card.readyForTilt) return;
      card.pointerActive = true;
      var t = e.touches[0];
      if (t) pointerTilt(card, t.clientX, t.clientY);
    }, { passive: true });

    el.addEventListener('touchmove', function (e) {
      if (!card.readyForTilt) return;
      var t = e.touches[0];
      if (!t) return;
      var rect = el.getBoundingClientRect();
      var inside = t.clientX >= rect.left && t.clientX <= rect.right && t.clientY >= rect.top && t.clientY <= rect.bottom;
      if (inside) {
        pointerTilt(card, t.clientX, t.clientY);
      } else {
        card.pointerActive = false;
        card.needsSnap = true;
      }
    }, { passive: true });

    var release = function () { card.pointerActive = false; card.needsSnap = true; };
    el.addEventListener('touchend', release);
    el.addEventListener('touchcancel', release);
  }

  document.querySelectorAll(SELECTOR).forEach(attachCard);
  if (cards.length) requestAnimationFrame(tick);
})();
