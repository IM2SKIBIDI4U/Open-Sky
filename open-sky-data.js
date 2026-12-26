// Open Sky — fleet, career and contract data.
// Pure game data only: the aircraft fleet, the special abilities, the pilot
// ranks and upgrade costs, and the contract board types. game.js imports these
// and runs the game logic.

export const SPECIAL_ABILITIES = {
  starfighter: { kind: 'cobra', name: 'COBRA', hint: 'COBRA \u00b7 NOSE UP \u00b7 SPEED BLEED', duration: 1.5, cooldown: 9 },
  yf23: { kind: 'kulbit', name: 'KULBIT', hint: 'KULBIT \u00b7 360\u00b0 FLAT SPIN', duration: 1.5, cooldown: 10 },
  umbrasr71: { kind: 'dash', name: 'MACH DASH', hint: 'MACH DASH \u00b7 AFTERBURNER SURGE', duration: 4.5, cooldown: 14 },
  concorde: { kind: 'dash', name: 'SUPERCRUISE', hint: 'SUPERCRUISE \u00b7 FULL POWER', duration: 5, cooldown: 14 },
  darkstar: { kind: 'ghost', name: 'GHOST', hint: 'GHOST \u00b7 STEALTH ACTIVE', duration: 6, cooldown: 15 },
  kestrelf16: { kind: 'nineg', name: '9G BREAK', hint: '9G BREAK \u00b7 TIGHT TURN', duration: 3.2, cooldown: 11 }
};

export const PILOT_RANKS = ['CADET', 'FIRST OFFICER', 'CAPTAIN', 'SENIOR CAPTAIN', 'CHIEF PILOT', 'ACE'];
export const PILOT_XP_PER_RANK = 600;
export const PLANE_UPGRADE_COSTS = [400, 800, 1400, 2200, 3200];
// The job board mirrors Airplane Simulator's contract colours: blue passenger
// bag, yellow celebrity, red politician, yellow cargo and red military cargo.
// Passenger/VIP work is limited by the aircraft's seats; cargo is not.
export const PILOT_CONTRACT_TYPES = [
  { id: 'passenger', label: 'PASSENGER RUN', unit: 'PASSENGER', unitPlural: 'PASSENGERS', minSeats: 2, minRank: 1, maxLoad: 3, mult: 1, weight: 4, tone: 'blue' },
  { id: 'cargo', label: 'CARGO RUN', unit: 'CRATE', unitPlural: 'CRATES', minSeats: 1, minRank: 1, maxLoad: 4, mult: 0.95, weight: 3, tone: 'cargo' },
  { id: 'celebrity', label: 'CELEBRITY CHARTER', unit: 'VIP', unitPlural: 'VIPS', minSeats: 4, minRank: 2, maxLoad: 4, mult: 1.45, weight: 2, tone: 'gold' },
  { id: 'military', label: 'MILITARY CARGO', unit: 'CRATE', unitPlural: 'CRATES', minSeats: 1, minRank: 2, maxLoad: 5, mult: 1.3, weight: 1, tone: 'red' },
  { id: 'government', label: 'GOVERNMENT FLIGHT', unit: 'OFFICIAL', unitPlural: 'OFFICIALS', minSeats: 4, minRank: 3, maxLoad: 4, mult: 1.75, weight: 1, tone: 'red' }
];
export const PILOT_MISSION_MAX = 3;
export const PILOT_MISSION_SAVE_INTERVAL = 4;

export const PLANES = [
  { id: 'skyhawk', style: 'prop', name: 'ZENITH 144', airframe: 'CESSNA 172 SKYHAWK', cost: 0, color: 0xf2f4f6, accent: 0xd8412f, thrust: 1, handling: 1, drag: 1, seats: 3, category: 'TRAINER', tagline: 'Starter trainer · 160 KT',
    desc: 'A friendly single-engine trainer with soft handling and a tough airframe. The best aircraft to learn takeoffs, landings and first crashes.', has: ['Single propeller', '3 seats', 'Fixed tricycle gear', 'Forgiving low-speed handling'] },
  { id: 'cub', style: 'taildragger', name: 'TAIGA 23', airframe: 'PIPER J-3 CUB', cost: 700, color: 0xf5d24a, accent: 0x2d5d3a, thrust: 0.92, handling: 1.06, drag: 1.06, seats: 2, category: 'TRAINER', tagline: 'Taildragger · short strips',
    desc: 'A classic two-seat taildragger built for short, rough strips. It lifts off in a short run and lands almost anywhere.', has: ['Tailwheel landing gear', '2 seats', 'Short takeoff and landing', 'Light on the controls'] },
  { id: 'seafarer', style: 'seaplane', name: 'TUNDRA 160', airframe: 'DHC-2 BEAVER', cost: 1100, color: 0xe8ecef, accent: 0x1f7ba8, thrust: 1.02, handling: 0.98, drag: 1.1, seats: 4, category: 'SPECIAL', tagline: 'Floatplane · water landings',
    desc: 'A rugged floatplane that starts and lands on water. Taxi off the sea, pick up friends and splash down beside any island.', has: ['Twin floats for water landings', '4 seats', 'Single propeller', 'Stable at low speed'] },
  { id: 'sailplane', style: 'glider', name: 'ZEPHYR R', airframe: 'SCHLEICHER ASK 21', cost: 1300, color: 0xf2f4f6, accent: 0x2f8f6b, thrust: 0.5, handling: 1.22, drag: 0.8, seats: 1, category: 'SPECIAL', tagline: 'Glider · long wings, no engine',
    desc: 'A long-winged glider with no engine. It trades thrust for glide, so keep the nose down and ride the wind.', has: ['No engine · glides', '1 seat', 'Long wings · very low drag', 'Very light controls'] },
  { id: 'corsair', style: 'jet', name: 'AIRBUS A220', airframe: 'AIRBUS A220-300', cost: 1400, color: 0xe9edf1, accent: 0x2457a6, thrust: 1.3, handling: 1.12, drag: 0.94, seats: 12, jet: true, category: 'AIRLINER', tagline: 'Classic twin-jet airliner',
    desc: 'A classic twin-jet airliner with a clean, fast airframe. It flies like a big jet but stays easy to handle.', has: ['Twin jet engines', '12 seats', 'Retractable landing gear', 'Fast, smooth cruiser'] },
  { id: 'barnstormer', style: 'stunt', name: 'SPITFIRE MK IX', airframe: 'SUPERMARINE SPITFIRE MK IX', cost: 1500, color: 0x4f6b3c, accent: 0xd9b04a, thrust: 1.15, handling: 1.42, drag: 0.95, seats: 1, category: 'FIGHTER', tagline: 'Classic prop fighter · agile',
    desc: 'A classic propeller fighter with sharp, responsive controls. It turns tight and rolls fast in a dogfight.', has: ['Single propeller fighter', '1 seat', 'Very high roll rate', 'Tight turning circle'] },
  { id: 'ironsidef4', style: 'jet', name: 'VOODOO F-101', airframe: 'MCDONNELL F-101C VOODOO', cost: 1600, color: 0x77838a, accent: 0xb94a32, thrust: 1.52, handling: 1.22, drag: 0.9, seats: 1, jet: true, category: 'FIGHTER', tagline: 'Heavy twin-engine interceptor',
    desc: 'A heavy twin-engine supersonic interceptor of the Phantom era. It brings speed and a strong airframe in exchange for a little agility.', has: ['Twin jet engines', '1 seat', 'High top speed', 'Heavy, strong airframe'] },
  { id: 'aerobat', style: 'stunt', name: 'SQUALL EF', airframe: 'EXTRA 330SC', cost: 1700, color: 0xe04a2f, accent: 0xf6f1e7, thrust: 1.12, handling: 1.38, drag: 0.94, seats: 1, category: 'FIGHTER', tagline: 'Aerobatic light fighter',
    desc: 'A light aerobatic fighter. It rolls and loops on command, ideal for close dogfights and reckless stunts.', has: ['Single propeller', '1 seat', 'Aerobatic controls', 'Light and quick to turn'] },
  { id: 'meridian', style: 'jet', name: 'DASH 35', airframe: 'LEARJET 35', cost: 1800, color: 0xe8edf2, accent: 0x35c7d6, thrust: 1.4, handling: 1.25, drag: 0.9, seats: 10, jet: true, category: 'AIRLINER', tagline: 'Fast twin-engine business jet',
    desc: 'A fast twin-engine business jet with lively handling for its size. Good for quick trips and formation flying.', has: ['Twin jet engines', '10 seats', 'Business jet agility', 'Retractable landing gear'] },
  { id: 'brutea10', style: 'highwing', name: 'BRUTE A-10', airframe: 'A-10C THUNDERBOLT II', cost: 1900, color: 0x66756a, accent: 0xd9c25a, thrust: 1.32, handling: 1.02, drag: 0.96, seats: 1, jet: true, category: 'FIGHTER', tagline: 'High-wing ground attacker',
    desc: 'A high-wing ground attacker with a wide, steady stance. It is slow to turn but very stable on an attack run.', has: ['Twin jet engines', '1 seat', 'High wing · stable gun platform', 'Strong low-speed control'] },
  { id: 'hammerfa18', style: 'jet', name: 'HAMMER F/A-18', airframe: 'F/A-18E SUPER HORNET', cost: 2000, color: 0x8a979f, accent: 0x2b4f8a, thrust: 1.62, handling: 1.3, drag: 0.88, seats: 2, jet: true, category: 'FIGHTER', tagline: 'Carrier strike fighter',
    desc: 'A carrier strike fighter with a great balance of speed and handling. A strong all-round dogfighter.', has: ['Twin jet engines', '2 seats', 'High thrust', 'Balanced turning and roll'] },
  { id: 'airliner', style: 'airliner', name: 'SHUTTLE 737', airframe: 'BOEING 737-800', cost: 2200, color: 0xf4f6f8, accent: 0xc0392b, thrust: 1.45, handling: 0.92, drag: 0.88, seats: 160, jet: true, category: 'AIRLINER', tagline: 'Short-haul twin-jet airliner',
    desc: 'A short-haul twin-jet airliner with room for 160. It is fast and heavy, so plan every turn early.', has: ['Twin jet engines', '160 seats', 'Large airliner wings', 'Retractable landing gear'] },
  { id: 'longhaul777', style: 'airliner', name: 'LONGHAUL 777', airframe: 'BOEING 777-300ER', cost: 2600, color: 0xf2f5f8, accent: 0x1c3f7a, thrust: 1.52, handling: 0.9, drag: 0.87, seats: 320, jet: true, category: 'AIRLINER', tagline: 'Long-range widebody twinjet',
    desc: 'A long-range widebody twinjet. It carries 320 passengers and keeps high speed with smooth, heavy controls.', has: ['Twin jet engines', '320 seats', 'Long-range cruiser', 'Heavy widebody airframe'] },
  { id: 'jumbo747', style: 'airliner', name: 'JUMBO 747', airframe: 'BOEING 747-400', cost: 3000, color: 0xf7f8fa, accent: 0xd8412f, thrust: 1.55, handling: 0.88, drag: 0.89, seats: 420, jet: true, category: 'AIRLINER', tagline: 'Four-engine widebody queen',
    desc: 'The four-engine queen of the skies. It is huge, fast and slow to roll, so give it room to turn.', has: ['Four jet engines', '420 seats', 'High speed', 'Slow but steady controls'] },
  { id: 'starfighter', style: 'delta', name: 'WRAITH F-22', airframe: 'F-22A RAPTOR', cost: 4200, color: 0x4b5560, accent: 0xd8412f, thrust: 1.78, handling: 1.42, drag: 0.84, seats: 1, jet: true, category: 'FIGHTER', tagline: 'Stealth air-dominance fighter',
    desc: 'A stealth air-dominance fighter with twin canted tails and vectored thrust. It is fast, sharp and built to win dogfights.', has: ['Twin jet engines', '1 seat', 'Stealth airframe · twin canted tails', 'Top speed and high roll rate'] },
  { id: 'ocelotf14', style: 'jet', name: 'OCELOT F-14', airframe: 'F-14D TOMCAT', cost: 3400, color: 0x8f9aa3, accent: 0xb33a34, thrust: 1.7, handling: 1.28, drag: 0.86, seats: 2, jet: true, category: 'FIGHTER', tagline: 'Variable-sweep fleet defender',
    desc: 'A fleet defender with long range and heavy thrust. It hunts fast targets and still turns well.', has: ['Twin jet engines', '2 seats', 'Long-range interceptor', 'Strong high-speed turn'] },
  { id: 'kestrelf16', style: 'delta', name: 'KESTREL F-16', airframe: 'F-16C FIGHTING FALCON', cost: 3800, color: 0x98a3aa, accent: 0xe05a2f, thrust: 1.74, handling: 1.46, drag: 0.85, seats: 1, jet: true, category: 'FIGHTER', tagline: 'Lightweight multirole fighter',
    desc: 'A lightweight multirole fighter with the sharpest handling in the fleet. It turns on a coin.', has: ['Single jet engine', '1 seat', 'Delta wing', 'Best-in-class agility'] },
  { id: 'lynxf35', style: 'jet', name: 'LYNX F-35', airframe: 'F-35A LIGHTNING II', cost: 4600, color: 0x6f7a82, accent: 0x5aa6d6, thrust: 1.76, handling: 1.38, drag: 0.86, seats: 1, jet: true, category: 'FIGHTER', tagline: 'Stealth multirole strike fighter',
    desc: 'A stealth multirole strike fighter. It blends high thrust with smooth, predictable handling.', has: ['Single jet engine', '1 seat', 'Stealth airframe', 'Balanced speed and control'] },
  { id: 'talonf15e', style: 'jet', name: 'TALON F-15E', airframe: 'F-15E STRIKE EAGLE', cost: 4800, color: 0x525f55, accent: 0xd7a23c, thrust: 1.8, handling: 1.32, drag: 0.84, seats: 2, jet: true, category: 'FIGHTER', tagline: 'Heavy long-range strike fighter',
    desc: 'A heavy long-range strike fighter. It has the most thrust of the twin-engine fighters and a solid turn.', has: ['Twin jet engines', '2 seats', 'Very high thrust', 'Strong strike airframe'] },
  { id: 'colossus380', style: 'airliner', name: 'COLOSSUS 380', airframe: 'AIRBUS A380-800', cost: 5500, color: 0xf8f9fb, accent: 0x1d5fa8, thrust: 1.58, handling: 0.84, drag: 0.9, seats: 560, jet: true, category: 'AIRLINER', tagline: 'Full-length double-deck giant',
    desc: 'The biggest airliner in the sky. It carries 560 passengers and needs wide turns and a long runway.', has: ['Four jet engines', '560 seats', 'Full double-deck size', 'Very heavy · plan ahead'] },
  { id: 'longbowb52', style: 'cargo', name: 'LONGBOW B-52', airframe: 'B-52H STRATOFORTRESS', cost: 5000, color: 0x6d7770, accent: 0xd1b24e, thrust: 1.55, handling: 0.8, drag: 0.94, seats: 6, jet: true, category: 'BOMBER', tagline: 'Eight-engine strategic bomber',
    desc: 'A strategic bomber with long wings and a huge airframe. It flies far and steady but turns slowly.', has: ['Eight jet engines', '6 crew seats', 'Long-range bomber', 'Wide, steady wings'] },
  { id: 'freighter', style: 'cargo', name: 'SPRUCE GOOSE', airframe: 'HUGHES H-4 SPRUCE GOOSE', cost: 3200, color: 0xc8d0d4, accent: 0x2d5f9a, thrust: 1.28, handling: 0.86, drag: 0.98, seats: 8, jet: true, category: 'CARGO', tagline: 'Huge flying-boat cargo hauler',
    desc: 'A giant flying-boat cargo hauler. It is slow to turn but carries a full load and lands on water.', has: ['Four jet engines', '8 seats', 'Cargo hold', 'Heavy and durable'] },
  { id: 'titan225', style: 'cargo', name: 'TITAN 124', airframe: 'ANTONOV AN-124 RUSLAN', cost: 6500, color: 0xeef2f5, accent: 0x2d74b8, thrust: 1.62, handling: 0.8, drag: 0.92, seats: 12, jet: true, category: 'CARGO', tagline: 'Four-engine heavy lifter',
    desc: 'A four-engine heavy lifter with huge wings. It is big, fast for its size and hard to stop turning.', has: ['Four jet engines', '12 seats', 'Heavy cargo lifter', 'Strong thrust and long range'] },
  { id: 'shadowb2', style: 'delta', name: 'SHADOW B-2', airframe: 'B-2A SPIRIT', cost: 6000, color: 0x24282d, accent: 0x8a96a0, thrust: 1.58, handling: 0.98, drag: 0.82, seats: 2, jet: true, category: 'BOMBER', tagline: 'Flying-wing stealth bomber',
    desc: 'A flying-wing stealth bomber. Its delta shape is fast and smooth in a straight line but slow to roll.', has: ['Flying-wing delta', '2 seats', 'Stealth bomber', 'Smooth high-speed glide'] },
  { id: 'frost57', style: 'jet', livery: 'cottoncandy', name: 'FROST TYPHOON', airframe: 'EUROFIGHTER TYPHOON', cost: 0, color: 0xff9ed1, accent: 0x9fe8ff, thrust: 1.42, handling: 1.34, drag: 0.87, seats: 1, jet: true, limitedUntil: '2027-01-15T23:59:59Z', category: 'FIGHTER', tagline: 'Limited winter event jet · free',
    desc: 'A limited winter-event jet in a real Eurofighter Typhoon airframe. It is quick, agile and free while the event runs.', has: ['Twin jet engines', '1 seat', 'Event livery', 'Quick and agile fighter'] },
  { id: 'umbrasr71', style: 'sst', name: 'UMBRA SR-71', airframe: 'SR-71 BLACKBIRD', cost: 7500, color: 0x1d2126, accent: 0xb34b2f, thrust: 1.92, handling: 1.12, drag: 0.82, seats: 2, jet: true, category: 'SPECIAL', tagline: 'Mach 3 reconnaissance blackbird',
    desc: 'A Mach 3 reconnaissance blackbird. It is one of the fastest aircraft in the game and very hard to catch.', has: ['Twin jet engines', '2 seats', 'Mach 3 top speed', 'Long delta wings'] },
  { id: 'trijet', style: 'airliner', name: 'AIRBUS A330', airframe: 'AIRBUS A330-300', cost: 5200, color: 0xeef2f4, accent: 0x2a6fb0, thrust: 1.58, handling: 0.94, drag: 0.87, seats: 220, jet: true, category: 'AIRLINER', tagline: 'Long-range widebody twinjet',
    desc: 'A long-range widebody twinjet. It carries 220 passengers with good speed and steady handling.', has: ['Twin jet engines', '220 seats', 'Long-range airliner', 'Smooth, stable controls'] },
  { id: 'concorde', style: 'sst', name: 'CONCORDE', airframe: 'AEROSPATIALE CONCORDE', cost: 12000, color: 0xf7f8fa, accent: 0x1f4f8a, thrust: 1.95, handling: 1.1, drag: 0.82, seats: 120, jet: true, category: 'AIRLINER', tagline: 'Supersonic delta airliner',
    desc: 'The supersonic delta airliner. It is the top aircraft in the hangar: the fastest, with a sleek delta wing.', has: ['Four jet engines', '120 seats', 'Supersonic delta wing', 'Top-tier speed and range'] },
  { id: 'yf23', style: 'delta', name: 'FELON SU-57', airframe: 'SUKHOI SU-57', cost: 7000, color: 0x3b4147, accent: 0x8d99a3, thrust: 1.84, handling: 1.44, drag: 0.83, seats: 1, jet: true, category: 'FIGHTER', tagline: 'Fifth-generation stealth fighter',
    desc: 'A fifth-generation stealth fighter with twin canted tails and supercruise. It is very fast, very smooth and hard to see on radar.', has: ['Twin jet engines', '1 seat', 'Stealth airframe · twin canted tails', 'Top speed and smooth handling'] },
  { id: 'darkstar', style: 'sst', name: 'NIGHTHAWK F-117', airframe: 'LOCKHEED F-117A NIGHTHAWK', cost: 9000, color: 0x23272c, accent: 0xd8412f, thrust: 1.98, handling: 1.08, drag: 0.8, seats: 1, jet: true, category: 'SPECIAL', tagline: 'Stealth ground-attack jet',
    desc: 'A stealth ground-attack jet with faceted panels and twin canted fins. It is hard to see on radar and hard to catch in the dark.', has: ['Twin jet engines', '1 seat', 'Faceted stealth airframe', 'Stealth ground attacker'] },
  { id: 'visitor', style: 'saucer', name: 'VISITOR', airframe: 'VISITOR SAUCER', cost: 15000, color: 0xd7dde3, accent: 0x62ffb0, thrust: 0.95, handling: 1.5, drag: 0.8, seats: 4, jet: true, category: 'SPECIAL', tagline: 'Extraterrestrial flying saucer',
    desc: 'An extraterrestrial flying saucer. It has no wings, no propeller and the best handling in the hangar.', has: ['Unknown jet engine', '4 seats', 'No wings · saucer disc', 'Extreme agility'] }
];
