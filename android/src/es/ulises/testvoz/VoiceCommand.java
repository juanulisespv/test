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
            .replaceFirst("^(?:(?:por favor|vale|pues|bueno|a ver) )+", "")
            .replaceFirst("(?: (?:por favor|gracias|creo))+$|^(?:por favor|gracias|creo)$", "");
        if (words.matches("(?:(?:puedes|podrias|quiero) )?(?:para|parar|deten|detener|termina|terminar|sal del|salir del)(?: el)? (?:test|repaso)")) return STOP;
        if (words.matches("(?:(?:(?:me|me la|la) )?(?:puedes|podrias)|quiero|quiero que)? ?(?:(?:repite|repetir|repitas|repiteme|vuelve a leer|volver a leer|vuelvas a leer|lee)(?: (?:la|esta|esa) pregunta)?|repitela|repetirla|repitemela|repitemelo|otra vez)(?: (?:otra vez|de nuevo))?")) return REPEAT;
        words = words.replaceFirst("^(?:(?:creo|pienso|diria) que )?(?:(?:mi respuesta|la respuesta|la correcta) (?:es|seria) |(?:me quedo con|elijo|escojo|selecciono|marco|pon|marca|digo|voy con|es|seria|respuesta) )?(?:la )?(?:(?:opcion|letra) )?", "");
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
