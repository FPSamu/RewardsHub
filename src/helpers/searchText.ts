const VOWELS: Record<string, string> = { a: '[aáä]', e: '[eéë]', i: '[iíï]', o: '[oóö]', u: '[uúü]', n: '[nñ]' };

/**
 * Expresión para buscar un texto escrito por una persona: los caracteres
 * especiales se toman literalmente y los acentos no importan.
 */
export const searchRegex = (text: string): RegExp => {
    const plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const escaped = plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(escaped.replace(/[aeioun]/g, (letter) => VOWELS[letter]), 'i');
};
