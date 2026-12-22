/** Presentation only: never rewrite a parser result, cached bio, or evidence. */
import { normalizeRole, ROLE_ALIASES, ROLE_TOKEN_CASE } from './role-normalization';

const CONNECTIVES = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'the', 'to', 'via', 'with']);
const COMPOUND_CASE = new Map(Object.values(ROLE_ALIASES).filter(value => value.includes('-')).map(value => [value.toLowerCase(), value]));

export function formatRoleLabel(role: string): string {
    let index = 0;
    const formatWord = (word: string): string => {
        const first = index++ === 0;
        const lower = word.toLowerCase();
        const canonical = ROLE_TOKEN_CASE[lower];
        if (canonical) return canonical;
        if (!first && CONNECTIVES.has(lower)) return lower;
        const characters = Array.from(lower);
        return (characters.shift()?.toUpperCase() || '') + characters.join('');
    };
    return normalizeRole(role).replace(/[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*(?:['’][\p{L}\p{N}]+)*(?:[+#]+)?(?:-[\p{L}\p{N}]+)*/gu, word => {
        const compound = COMPOUND_CASE.get(word.toLowerCase());
        if (compound) { index++; return compound; }
        return word.split('-').map(formatWord).join('-');
    });
}
