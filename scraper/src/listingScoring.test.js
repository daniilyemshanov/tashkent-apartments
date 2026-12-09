import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEntityKey } from './listingScoring.js';

test('makeEntityKey deduplicates cross-platform listings without phone when all 4 geo fields exist', () => {
  const realting = makeEntityKey({
    source: 'realting',
    deal_type: 'sale',
    property_type: 'apartment',
    district: 'Юнусабадский',
    rooms: 3,
    area: 71.5,
    floor: 4,
    url: 'https://realting.uz/property/111',
  });
  const uybor = makeEntityKey({
    source: 'uybor',
    deal_type: 'sale',
    property_type: 'apartment',
    district: 'Юнусабадский',
    rooms: 3,
    area: 72,
    floor: 4,
    url: 'https://uybor.uz/listings/222',
  });
  assert.equal(realting, uybor);
  assert.match(realting, /^geo:sale:apartment:/);
});

test('makeEntityKey falls back to url when any of district/rooms/area/floor is missing', () => {
  const noFloor = makeEntityKey({
    source: 'realting',
    deal_type: 'sale',
    property_type: 'apartment',
    district: 'Юнусабадский',
    rooms: 3,
    area: 72,
    floor: null,
    url: 'https://realting.uz/property/111',
  });
  const noFloorOther = makeEntityKey({
    source: 'uybor',
    deal_type: 'sale',
    property_type: 'apartment',
    district: 'Юнусабадский',
    rooms: 3,
    area: 72,
    floor: null,
    url: 'https://uybor.uz/listings/222',
  });
  assert.match(noFloor, /^url:/);
  assert.notEqual(noFloor, noFloorOther);
});

test('makeEntityKey differentiates two different apartments from the same owner phone', () => {
  const flat1 = makeEntityKey({
    phone_normalized: '998901234567',
    rooms: 2,
    area: 56,
  });
  const flat2 = makeEntityKey({
    phone_normalized: '998901234567',
    rooms: 3,
    area: 80,
  });
  assert.notEqual(flat1, flat2);
  assert.equal(flat1, 'phone:998901234567:2r:56m');
  assert.equal(flat2, 'phone:998901234567:3r:80m');
});
