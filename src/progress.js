// Progress: what you own, what you have driven, purchases and repairs.
// Everything flows through emit(event, data); main.js reports what happened in the world.
import { state, save, addFunds, spend, today, shortMoney } from './state.js';
import { CARS, JETS, STARTER_CARS, STARTER_JETS } from './catalog.js';

let notify = () => {};
/** fn({ title, amount, kind }) is called for every reward, purchase and milestone. */
export function onNotify(fn) { notify = fn; }

// ---------- ownership ----------
export const ownsCar = () => false;
export const isWrittenOff = () => false;
export const carCondition = () => 100;
export const ownsJet = () => false;
export const ownedJetIds = () => [];
/** Bought cars that live in this world (unused in Driving City). */
export const boughtCarsIn = () => [];

// ---------- events ----------
let dirty = false;
/** what happened in the world: the distance and top-speed stats come from here */
export function emit(evt, data) {
  const s = state.stats;
  if (evt === 'km') { s.km += data; dirty = true; }
  if (evt === 'speed' && data > s.topKmh) { s.topKmh = Math.round(data); dirty = true; }
}

/** Call every frame; batches saves for the high-frequency stats. */
let saveTimer = 0;
export function tick(dt) {
  saveTimer += dt;
  if (dirty && saveTimer > 4) { save(); dirty = false; saveTimer = 0; }
}

export function buyCar(id, homeId) {
  const c = CARS[id];
  if (!c?.price || ownsCar(id) || !spend(c.price, `Bought ${c.maker} ${c.model}`)) return false;
  const off = state.cars.writtenOff.indexOf(id);
  if (off >= 0) state.cars.writtenOff.splice(off, 1);
  state.cars.condition[id] = 100; // fresh off the forecourt
  if (!state.owned.cars.some((x) => x.id === id)) state.owned.cars.push({ id, world: homeId });
  save();
  notify({ kind: 'buy', title: `${c.maker} ${c.model} delivered`, amount: -c.price });
  return true;
}
// ---------- crash damage (disabled: UK driving simulator — crashes mark driving-test faults, no towing or bills) ----------
export function damageCar() {
  return { cost: 0, writeOff: false, condition: 100, insured: true, car: 'the learner car' };
}
export function repairCar() { return false; }
export function recoverCar() { return false; }
export function garageIssues() { return []; }
export function buyJet(id) {
  const j = JETS[id];
  if (!j?.price || ownsJet(id) || !spend(j.price, `Bought ${j.maker} ${j.model}`)) return false;
  state.owned.jets.push(id);
  save();
  notify({ kind: 'buy', title: `${j.maker} ${j.model} is waiting at your jet park`, amount: -j.price });
  return true;
}
export function recordFlight() {
  state.stats.flights += 1;
  emit('fly');
  save();
}

export function netWorth() {
  const cars = state.owned.cars.reduce((s, c) => s + (CARS[c.id]?.price || 0), 0);
  const jets = state.owned.jets.reduce((s, id) => s + (JETS[id]?.price || 0), 0);
  return state.balance + cars + jets;
}
export { shortMoney };
