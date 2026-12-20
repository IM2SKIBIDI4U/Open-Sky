// Start the game after the CrazyGames SDK has finished its own init.
// The SDK Data module must be ready before the game modules read saved
// progress, so that a logged in player's cloud save is loaded first. When the
// SDK is absent, disabled or slow (4 second cap) the game starts as usual.
import { cgSettled } from './crazygames.js?v=8';

function start() {
  import('./game.js?v=307');
  import('./arena/ui.js?v=35');
}

cgSettled().then(start, start);
