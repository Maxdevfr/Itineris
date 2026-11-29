use std::time::Duration;

/// Services web autorisés. L'interface ne peut appeler que ces adresses.
const SERVICES: &[(&str, &str)] = &[
    // Calcul d'itinéraires (OpenStreetMap + relief SRTM)
    ("brouter", "https://brouter.de/brouter"),
    // Recherche de lieux avec suggestions pendant la frappe
    ("photon", "https://photon.komoot.io/api/"),
    ("photon_reverse", "https://photon.komoot.io/reverse"),
    // Points d'intérêt OpenStreetMap (points d'eau, toilettes)
    ("overpass", "https://overpass-api.de/api/interpreter"),
    ("overpass_mirror", "https://overpass.kumi.systems/api/interpreter"),
    // Météo au point de départ
    ("meteo", "https://api.open-meteo.com/v1/forecast"),
];

struct Http(reqwest::Client);

/// Requête GET vers un service autorisé ; renvoie le corps de la réponse.
#[tauri::command]
async fn api_get(
    http: tauri::State<'_, Http>,
    service: String,
    params: Vec<(String, String)>,
) -> Result<String, String> {
    let base = SERVICES
        .iter()
        .find(|(name, _)| *name == service)
        .map(|(_, url)| *url)
        .ok_or_else(|| format!("Service inconnu : {service}"))?;

    let resp = http.0.get(base).query(&params).send().await.map_err(|e| {
        if e.is_timeout() {
            "Le service met trop de temps à répondre.".to_string()
        } else {
            format!("Connexion impossible ({service}) : vérifie ta connexion internet.")
        }
    })?;

    let status = resp.status();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        let detail: String = body.trim().chars().take(300).collect();
        return Err(format!("{service} ({}) : {detail}", status.as_u16()));
    }
    Ok(body)
}

/// Écrit le fichier GPX au chemin choisi par l'utilisateur.
#[tauri::command]
fn save_gpx(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(|e| format!("Écriture impossible : {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let client = reqwest::Client::builder()
        .user_agent(concat!(
            "Itineris/",
            env!("CARGO_PKG_VERSION"),
            " (desktop running loop planner)"
        ))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(45))
        .build()
        .expect("client HTTP");

    tauri::Builder::default()
        .manage(Http(client))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![api_get, save_gpx])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
