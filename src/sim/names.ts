/** Name pools for newly created people. */
import type { Rng } from './rng';

const MALE = [
  'Adam', 'Ahmed', 'Alex', 'Ben', 'Bram', 'Carlos', 'Daan', 'David', 'Eli', 'Emil', 'Finn', 'Gabriel', 'Hugo',
  'Ivan', 'Jack', 'Jan', 'Jonas', 'Joris', 'Kai', 'Lars', 'Leo', 'Liam', 'Lucas', 'Luuk', 'Marco', 'Mateo',
  'Max', 'Milan', 'Noah', 'Omar', 'Oscar', 'Pablo', 'Pieter', 'Rafael', 'Ruben', 'Sam', 'Sem', 'Thijs',
  'Thomas', 'Tim', 'Tobias', 'Victor', 'Wim', 'Yusuf', 'Zayn', 'Arjun', 'Kenji', 'Mateus', 'Nico', 'Otto',
];
const FEMALE = [
  'Amira', 'Anna', 'Ava', 'Bo', 'Chloe', 'Daria', 'Eva', 'Emma', 'Esther', 'Fenna', 'Freya', 'Hanna', 'Ines',
  'Isa', 'Julia', 'Lara', 'Lea', 'Lieke', 'Lina', 'Lotte', 'Lucia', 'Maria', 'Maya', 'Mila', 'Nina', 'Noor',
  'Olivia', 'Priya', 'Rosa', 'Sara', 'Sofia', 'Sophie', 'Tess', 'Vera', 'Yara', 'Zoe', 'Aiko', 'Elif',
  'Fatima', 'Ingrid', 'Johanna', 'Leila', 'Marta', 'Nadia', 'Saskia', 'Tamar', 'Wilma', 'Femke', 'Iris', 'Mei',
];
const SURNAMES = [
  'de Vries', 'Jansen', 'Bakker', 'Visser', 'Smit', 'Meijer', 'Mulder', 'de Boer', 'Bos', 'Vos', 'Peters',
  'Hendriks', 'Dekker', 'Brouwer', 'de Wit', 'Dijkstra', 'Smits', 'van Dijk', 'Kok', 'Verhoeven', 'Schouten',
  'Müller', 'Schmidt', 'Fischer', 'Weber', 'Wagner', 'Becker', 'Hoffmann', 'Martin', 'Bernard', 'Dubois',
  'Garcia', 'Rossi', 'Novak', 'Kowalski', 'Nielsen', 'Hansen', 'Larsen', 'Andersson', 'Silva', 'Costa',
  'Yilmaz', 'Kaya', 'El Amrani', 'Nguyen', 'Tanaka', 'Patel', 'Okafor', 'Murphy', 'Walsh', 'Evans', 'Clarke',
];

export function firstName(rng: Rng, sex: 'M' | 'F') {
  return rng.pick(sex === 'M' ? MALE : FEMALE);
}
export function surname(rng: Rng) {
  return rng.pick(SURNAMES);
}
