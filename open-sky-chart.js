// Open Sky — en-route navigation chart.
// Draws the whole island onto a 2D canvas: every strip with its runway heading,
// the active contract with its range, wind, scale and the aircraft. game.js owns
// the canvas, the open/close state and the data; this module only paints.

export function drawEnrouteChart({ ctx, size, compact, plane, sites, map, mapBounds, destination, heading, wind: windIn, runwayNumber }) {
    // The chart is a 1024 px canvas drawn into the card. On a phone it is shown
  // at a third of that width, so type has to be sized for the glass, not the
  // backing store, or every label lands at 5 px tall.
  let minX = plane.position.x - 600, maxX = plane.position.x + 600;
  let minZ = plane.position.z - 600, maxZ = plane.position.z + 600;
  for (const site of sites) {
    const reach = Math.max(130, (site.radius || 80) + 80);
    minX = Math.min(minX, site.x - reach);
    maxX = Math.max(maxX, site.x + reach);
    minZ = Math.min(minZ, site.z - reach);
    maxZ = Math.max(maxZ, site.z + reach);
  }
  if (mapBounds) {
    minX = Math.min(minX, mapBounds.minX - 80);
    maxX = Math.max(maxX, mapBounds.maxX + 80);
    minZ = Math.min(minZ, mapBounds.minZ - 80);
    maxZ = Math.max(maxZ, mapBounds.maxZ + 80);
  }
  const spanX = Math.max(600, maxX - minX);
  const spanZ = Math.max(600, maxZ - minZ);
  const pad = 58;
  const scale = Math.min((size - pad * 2) / spanX, (size - pad * 2) / spanZ);
  const originX = (size - spanX * scale) / 2;
  const originY = (size - spanZ * scale) / 2;
  const sx = (x) => originX + (x - minX) * scale;
  // +Z is north on this chart, so screen Y runs down from the maximum Z.
  const sy = (z) => originY + (maxZ - z) * scale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#07141d';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#0b2634';
  ctx.fillRect(pad * 0.4, pad * 0.4, size - pad * 0.8, size - pad * 0.8);
  // One-kilometre graticule.
  ctx.strokeStyle = 'rgba(120,190,215,.12)';
  ctx.lineWidth = 1;
  const gridStep = scale * 1000 >= 26 ? 1000 : 2000;
  for (let x = Math.ceil(minX / gridStep) * gridStep; x <= maxX; x += gridStep) {
    ctx.beginPath(); ctx.moveTo(sx(x), pad * 0.4); ctx.lineTo(sx(x), size - pad * 0.4); ctx.stroke();
  }
  for (let z = Math.ceil(minZ / gridStep) * gridStep; z <= maxZ; z += gridStep) {
    ctx.beginPath(); ctx.moveTo(pad * 0.4, sy(z)); ctx.lineTo(size - pad * 0.4, sy(z)); ctx.stroke();
  }
  // Bake the city street plan into the chart so the urban island reads exactly
  // like it does in the cockpit minimap.
  if (map && mapBounds) {
    const bounds = mapBounds;
    ctx.save();
    ctx.globalAlpha = 0.78;
    ctx.drawImage(map, sx(bounds.minX), sy(bounds.maxZ), (bounds.maxX - bounds.minX) * scale, (bounds.maxZ - bounds.minZ) * scale);
    ctx.restore();
  }
  // The contract strip gets one label with the range; the same strip's plain
  // name is skipped below so the two do not stack on top of each other.
    const drawRunway = (site, lineWidth) => {
    const heading = site.heading;
    const half = (site.length || 160) / 2;
    const x1 = sx(site.x - Math.sin(heading) * half), y1 = sy(site.z - Math.cos(heading) * half);
    const x2 = sx(site.x + Math.sin(heading) * half), y2 = sy(site.z + Math.cos(heading) * half);
    ctx.strokeStyle = 'rgba(238,244,242,.94)';
    ctx.lineWidth = Math.max(2, lineWidth);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    return { x1, y1, x2, y2 };
  };
  for (const site of sites) {
    const px = sx(site.x), py = sy(site.z);
    if (site.island) {
      const radius = Math.max(7, (site.radius || 40) * scale);
      ctx.beginPath();
      ctx.arc(px, py, radius * 1.16, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(224,210,166,.66)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(57,94,64,.96)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(160,210,175,.5)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      drawRunway(site, Math.max(2, (site.width || 24) * scale * 0.9));
    } else {
      ctx.fillStyle = 'rgba(77,96,110,.9)';
      const w = (site.width || 34) * scale;
      const l = (site.length || 280) * scale;
      ctx.save();
      ctx.translate(px, py);
      // Canvas y grows downward while the chart's z grows upward, so the pad
      // takes the un-negated heading to lie along the runway line below.
      ctx.rotate(site.heading);
      ctx.fillRect(-w / 2 - 8, -l / 2, w + 16, l);
      ctx.restore();
      drawRunway(site, Math.max(2, (site.width || 34) * scale));
    }
    // Runway number at each end, so the chart is a real approach briefing.
    const numberLow = runwayNumber(site.heading);
    const numberHigh = runwayNumber(site.heading + Math.PI);
    const hx = Math.sin(site.heading), hz = Math.cos(site.heading);
    const half = (site.length || 160) / 2;
    ctx.font = 'bold ' + (compact ? 22 : 12) + 'px Arial';
    ctx.fillStyle = 'rgba(240,248,252,.92)';
    ctx.textAlign = 'center';
    ctx.fillText(numberLow, sx(site.x - hx * half), sy(site.z - hz * half) + 18);
    ctx.fillText(numberHigh, sx(site.x + hx * half), sy(site.z + hz * half) - 8);
    const isDestinationSite = destination &&
      (destination === site ||
        destination.name.trim().toLowerCase() === site.name.trim().toLowerCase() ||
        Math.hypot(destination.x - site.x, destination.z - site.z) < 1);
    if (isDestinationSite) {
      // One label for the contract strip: the site name and the live range in
      // the same magenta as the course line, so it can never stack with a
      // separate destination caption.
      const range = Math.round(Math.hypot(site.x - plane.position.x, site.z - plane.position.z));
      const label = site.name + ' · ' + (range >= 1000 ? (range / 1000).toFixed(1) + ' KM' : range + ' M');
      ctx.font = 'bold ' + (compact ? 30 : 16) + 'px Arial';
      const labelWidth = ctx.measureText(label).width;
      const offset = compact ? 14 : 10;
      const fitsRight = px + offset + labelWidth <= size - 12;
      const labelX = fitsRight ? px + offset : Math.max(12, px - offset);
      const labelY = py - (compact ? 16 : 12);
      ctx.textAlign = fitsRight ? 'left' : 'right';
      ctx.lineWidth = compact ? 5 : 3;
      ctx.strokeStyle = 'rgba(4,16,26,.85)';
      ctx.strokeText(label, labelX, labelY);
      ctx.fillStyle = '#ffd0ef';
      ctx.fillText(label, labelX, labelY);
      ctx.textAlign = 'left';
    } else {
      // Smaller type and the label sits above the island, clear of the runway
      // numbers; a dark halo keeps it readable when labels are close together.
      ctx.font = 'bold ' + (compact ? (site.island ? 26 : 22) : (site.island ? 15 : 13)) + 'px Arial';
      const label = site.name;
      const labelWidth = ctx.measureText(label).width;
      const offset = compact ? 14 : 10;
      const fitsRight = px + offset + labelWidth <= size - 12;
      const labelX = fitsRight ? px + offset : Math.max(12, px - offset);
      const labelY = py - (site.island
        ? Math.max(compact ? 16 : 10, (site.radius || 40) * scale * (compact ? 0.95 : 0.7))
        : (compact ? 13 : 10));
      ctx.textAlign = fitsRight ? 'left' : 'right';
      ctx.lineWidth = compact ? 5 : 3;
      ctx.strokeStyle = 'rgba(4,16,26,.85)';
      ctx.strokeText(label, labelX, labelY);
      ctx.fillStyle = site.island ? '#c9f2d7' : '#bfe9ff';
      ctx.fillText(label, labelX, labelY);
      ctx.textAlign = 'left';
    }
  }
  // The flight plan: plane to the active contract strip.
  if (destination) {
    const ax = sx(plane.position.x), ay = sy(plane.position.z);
    const bx = sx(destination.x), by = sy(destination.z);
    ctx.save();
    ctx.setLineDash([12, 9]);
    ctx.strokeStyle = 'rgba(255,106,205,.8)';
    ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = '#ff6acd';
    ctx.fillRect(-8, -8, 16, 16);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(-8, -8, 16, 16);
    ctx.restore();
  }
  // Aircraft, heading up the page (0 = north / +Z).
  const px = sx(plane.position.x), py = sy(plane.position.z);
  for (const ring of [1000, 2000, 3000]) {
    const radius = ring * scale;
    if (radius > size * 0.7) continue;
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(120,210,235,.14)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(heading);
  ctx.fillStyle = '#45d9ff';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -17); ctx.lineTo(12, 13); ctx.lineTo(0, 7); ctx.lineTo(-12, 13);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  // Compass rose, wind and scale.
  ctx.save();
  ctx.translate(size - 74, 72);
  ctx.strokeStyle = 'rgba(180,225,240,.55)';
  ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.arc(0, 0, 26, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#d9f3ff';
  ctx.font = 'bold ' + (compact ? 26 : 16) + 'px Arial';
  ctx.textAlign = 'center';
  ctx.fillText('N', 0, -34);
  ctx.beginPath(); ctx.moveTo(0, -26); ctx.lineTo(5, 0); ctx.lineTo(-5, 0); ctx.closePath(); ctx.fill();
  ctx.restore();
  const wind = windIn;
  const windKnots = Math.round(Math.hypot(wind.x, wind.z) * 1.944);
  const windFrom = Math.round(((wind.from * 180 / Math.PI) + 360) % 360) % 360;
  ctx.save();
  ctx.translate(72, size - 64);
  ctx.rotate(Math.atan2(-wind.z, wind.x));
  ctx.strokeStyle = '#9fe7ff';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(-20, 0); ctx.lineTo(16, 0); ctx.lineTo(6, -8); ctx.moveTo(16, 0); ctx.lineTo(6, 8); ctx.stroke();
  ctx.restore();
  ctx.font = 'bold ' + (compact ? 26 : 15) + 'px Arial';
  ctx.fillStyle = '#9fe7ff';
  ctx.textAlign = 'left';
  ctx.fillText('WIND ' + String(windFrom).padStart(3, '0') + '° / ' + String(windKnots).padStart(2, '0') + ' KT', 100, size - 58);
  const metresPerPixel = 1 / scale;
  const raw = 150 * metresPerPixel;
  const step = raw >= 1000 ? Math.max(1000, Math.round(raw / 1000) * 1000) : Math.max(100, Math.round(raw / 100) * 100);
  const bar = step * scale;
  ctx.strokeStyle = 'rgba(220,240,250,.85)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(100, size - 34); ctx.lineTo(100 + bar, size - 34);
  ctx.moveTo(100, size - 40); ctx.lineTo(100, size - 28);
  ctx.moveTo(100 + bar, size - 40); ctx.lineTo(100 + bar, size - 28);
  ctx.stroke();
  ctx.font = 'bold ' + (compact ? 24 : 14) + 'px Arial';
  ctx.fillStyle = '#dcecf5';
  ctx.fillText(step >= 1000 ? (step / 1000).toFixed(0) + ' KM' : step + ' M', 100, size - 46);
  ctx.font = 'bold ' + (compact ? 22 : 13) + 'px Arial';
  ctx.fillStyle = 'rgba(180,210,225,.75)';
  ctx.fillText('OPEN SKY · ENROUTE CHART · ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), 40, 54);
}
