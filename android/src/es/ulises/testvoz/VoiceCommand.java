package es.ulises.testvoz;

import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class VoiceCommand {
    static final String REPEAT = "repeat";
    static final String STOP = "stop";
    private static final Pattern PHONETIC = Pattern.compile(
        "^(?:(a|b|be|v|ve|c|ce|se|d|de) (?:de )?)?(?:de )?(asturias|barcelona|casa|dedo)$");

    static String parse(String transcript) {
        String words = Normalizer.normalize(transcript.toLowerCase(Locale.ROOT), Normalizer.Form.NFD)
            .replaceAll("\\p{M}+", "").replaceAll("[^a-z]+", " ").trim()
            .replaceFirst("^por favor ", "").replaceFirst(" por favor$", "");
        if (words.matches("para el test|termina el test|deten el test")) return STOP;
        if (words.matches("repite|repetir|repitela|repiteme|repitemelo|repitemela|otra vez|repite la pregunta|repiteme la pregunta")) return REPEAT;
        words = words.replaceFirst("^(?:(?:mi respuesta es|respuesta|opcion|es) )?(?:la )?", "");
        Matcher phonetic = PHONETIC.matcher(words);
        if (phonetic.matches()) {
            String name = phonetic.group(1);
            String place = phonetic.group(2);
            switch (place) {
                case "asturias": return name == null || name.equals("a") ? "A" : null;
                case "barcelona": return name == null || name.matches("b|be|v|ve") ? "B" : null;
                case "casa": return name == null || name.matches("c|ce|se") ? "C" : null;
                case "dedo": return name == null || name.matches("d|de") ? "D" : null;
                default: return null;
            }
        }
        switch (words) {
            case "a": return "A";
            case "b": case "be": case "ve": return "B";
            case "c": case "ce": return "C";
            case "d": case "de": return "D";
            default: return null;
        }
    }
}
