use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use wasm_bindgen::prelude::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum PlaceKind {
    Country,
    City,
    Town,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum TravelMode {
    Plane,
    Train,
    Bus,
    Car,
    Ferry,
    Hike,
}

impl TravelMode {
    pub fn from_str_opt(value: &str) -> Option<Self> {
        match value.trim().to_lowercase().as_str() {
            "plane" => Some(Self::Plane),
            "train" => Some(Self::Train),
            "bus" => Some(Self::Bus),
            "car" => Some(Self::Car),
            "ferry" => Some(Self::Ferry),
            "hike" => Some(Self::Hike),
            _ => None,
        }
    }
}

pub fn validate_google_photo(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Photo URL cannot be empty.".into());
    }
    let rest = trimmed
        .strip_prefix("https://")
        .ok_or_else(|| "Google Photos URL must start with https://".to_string())?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("Invalid Google Photos URL host.".into());
    }
    let host = authority.split(':').next().unwrap_or("").to_ascii_lowercase();
    let is_cdn = host
        .strip_prefix("lh")
        .and_then(|r| r.strip_suffix(".googleusercontent.com"))
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()));
    let allowed = host == "photos.google.com" || host == "photos.app.goo.gl" || is_cdn;
    if !allowed {
        return Err(
            "Only Google Photos URLs (photos.google.com, photos.app.goo.gl, or lh3.googleusercontent.com) are allowed."
                .into(),
        );
    }
    Ok(trimmed.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Stop {
    pub id: u64,
    pub name: String,
    pub kind: PlaceKind,
    pub country: String,
    pub date: String,
    pub notes: String,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    #[serde(default)]
    pub travel_mode: Option<TravelMode>,
    #[serde(default)]
    pub route_break_before: bool,
    #[serde(default)]
    pub photo_urls: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct JourneyStats {
    pub total_stops: usize,
    pub countries: usize,
    pub cities: usize,
    pub towns: usize,
    pub distance_km: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Journey {
    pub title: String,
    pub traveler: String,
    pub stops: Vec<Stop>,
    next_id: u64,
}

impl Journey {
    pub fn new(title: impl Into<String>, traveler: impl Into<String>) -> Self {
        Self {
            title: title.into(),
            traveler: traveler.into(),
            stops: Vec::new(),
            next_id: 1,
        }
    }

    pub fn add_stop(
        &mut self,
        name: String,
        kind: PlaceKind,
        country: String,
        date: String,
        notes: String,
        lat: Option<f64>,
        lon: Option<f64>,
    ) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.stops.push(Stop {
            id,
            name,
            kind,
            country,
            date,
            notes,
            lat,
            lon,
            travel_mode: None,
            route_break_before: false,
            photo_urls: Vec::new(),
        });
        id
    }

    pub fn remove_stop(&mut self, id: u64) -> bool {
        let len = self.stops.len();
        self.stops.retain(|s| s.id != id);
        self.stops.len() != len
    }

    pub fn update_stop_coords(&mut self, id: u64, lat: Option<f64>, lon: Option<f64>) -> bool {
        if let Some(stop) = self.stops.iter_mut().find(|s| s.id == id) {
            stop.lat = lat;
            stop.lon = lon;
            true
        } else {
            false
        }
    }

    pub fn update_stop_travel(&mut self, id: u64, travel_mode: Option<TravelMode>) -> bool {
        if let Some(stop) = self.stops.iter_mut().find(|s| s.id == id) {
            stop.travel_mode = travel_mode;
            true
        } else {
            false
        }
    }

    pub fn add_stop_photo(&mut self, id: u64, raw_url: &str) -> Result<bool, String> {
        let valid = validate_google_photo(raw_url)?;
        if let Some(stop) = self.stops.iter_mut().find(|s| s.id == id) {
            if !stop.photo_urls.contains(&valid) {
                stop.photo_urls.push(valid);
            }
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn remove_stop_photo(&mut self, id: u64, index: usize) -> bool {
        if let Some(stop) = self.stops.iter_mut().find(|s| s.id == id) {
            if index < stop.photo_urls.len() {
                stop.photo_urls.remove(index);
                return true;
            }
        }
        false
    }

    pub fn stats(&self) -> JourneyStats {
        let mut countries = HashSet::new();
        let mut cities = HashSet::new();
        let mut towns = HashSet::new();

        for stop in &self.stops {
            let c = stop.country.trim().to_lowercase();
            if !c.is_empty() {
                countries.insert(c);
            }
            let n = stop.name.trim().to_lowercase();
            match stop.kind {
                PlaceKind::Country if !n.is_empty() => {
                    countries.insert(n);
                }
                PlaceKind::City if !n.is_empty() => {
                    cities.insert(n);
                }
                PlaceKind::Town if !n.is_empty() => {
                    towns.insert(n);
                }
                _ => {}
            }
        }

        let mut distance_km = 0.0;
        for pair in self.stops.windows(2) {
            if pair[1].route_break_before {
                continue;
            }
            if let (Some(a_lat), Some(a_lon), Some(b_lat), Some(b_lon)) =
                (pair[0].lat, pair[0].lon, pair[1].lat, pair[1].lon)
            {
                distance_km += haversine_km((a_lat, a_lon), (b_lat, b_lon));
            }
        }

        JourneyStats {
            total_stops: self.stops.len(),
            countries: countries.len(),
            cities: cities.len(),
            towns: towns.len(),
            distance_km: (distance_km * 10.0).round() / 10.0,
        }
    }

    pub fn encode_share(&self) -> Result<String, String> {
        let json = serde_json::to_vec(self).map_err(|e| e.to_string())?;
        Ok(b64url_encode(&json))
    }

    pub fn decode_share(token: &str) -> Result<Self, String> {
        let bytes = b64url_decode(token.trim())?;
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())
    }
}

fn haversine_km(a: (f64, f64), b: (f64, f64)) -> f64 {
    let r = 6371.0;
    let dlat = (b.0 - a.0).to_radians();
    let dlon = (b.1 - a.1).to_radians();
    let lat1 = a.0.to_radians();
    let lat2 = b.0.to_radians();
    let h = (dlat / 2.0).sin().powi(2) + lat1.cos() * lat2.cos() * (dlon / 2.0).sin().powi(2);
    2.0 * r * h.sqrt().asin()
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn b64url_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity((input.len() * 4).div_ceil(3));
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64[((n >> 18) & 63) as usize] as char);
        out.push(B64[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64[((n >> 6) & 63) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(B64[(n & 63) as usize] as char);
        }
    }
    out
}

fn b64url_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut vals = Vec::with_capacity(input.len());
    for b in input.bytes() {
        if b == b'=' {
            continue;
        }
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            _ => return Err("invalid share token character".into()),
        };
        vals.push(v as u32);
    }
    let mut out = Vec::with_capacity((vals.len() * 3) / 4);
    for chunk in vals.chunks(4) {
        if chunk.len() < 2 {
            return Err("truncated share token".into());
        }
        let n = (chunk[0] << 18)
            | (chunk[1] << 12)
            | (chunk.get(2).copied().unwrap_or(0) << 6)
            | chunk.get(3).copied().unwrap_or(0);
        out.push(((n >> 16) & 255) as u8);
        if chunk.len() > 2 {
            out.push(((n >> 8) & 255) as u8);
        }
        if chunk.len() > 3 {
            out.push((n & 255) as u8);
        }
    }
    Ok(out)
}

#[wasm_bindgen]
pub fn default_journey_json() -> String {
    serde_json::to_string(&Journey::new("My Journey", "Traveler"))
        .expect("serializing the default journey should not fail")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_stats_and_distance() {
        let mut j = Journey::new("Euro Rail", "Sam");
        j.add_stop(
            "Prague".into(),
            PlaceKind::City,
            "Czechia".into(),
            "2026-06-01".into(),
            "".into(),
            Some(50.0755),
            Some(14.4378),
        );
        j.add_stop(
            "Cesky Krumlov".into(),
            PlaceKind::Town,
            "Czechia".into(),
            "2026-06-03".into(),
            "".into(),
            Some(48.8127),
            Some(14.3175),
        );
        j.add_stop(
            "Vienna".into(),
            PlaceKind::City,
            "Austria".into(),
            "2026-06-05".into(),
            "".into(),
            Some(48.2082),
            Some(16.3738),
        );

        let s = j.stats();
        assert_eq!(s.total_stops, 3);
        assert_eq!(s.countries, 2);
        assert_eq!(s.cities, 2);
        assert_eq!(s.towns, 1);
        assert!(s.distance_km > 250.0 && s.distance_km < 350.0);
    }

    #[test]
    fn route_breaks_exclude_unrecorded_legs_from_distance() {
        let mut j = Journey::new("Recorded flights", "Sam");
        j.add_stop(
            "Kuala Lumpur".into(),
            PlaceKind::City,
            "Malaysia".into(),
            "2025-01-01".into(),
            "".into(),
            Some(3.1390),
            Some(101.6869),
        );
        let break_id = j.add_stop(
            "Manila".into(),
            PlaceKind::City,
            "Philippines".into(),
            "2025-01-02".into(),
            "".into(),
            Some(14.5995),
            Some(120.9842),
        );
        j.stops
            .iter_mut()
            .find(|stop| stop.id == break_id)
            .unwrap()
            .route_break_before = true;
        j.add_stop(
            "Cebu".into(),
            PlaceKind::City,
            "Philippines".into(),
            "2025-01-03".into(),
            "".into(),
            Some(10.3157),
            Some(123.8854),
        );

        assert_eq!(
            j.stats().distance_km,
            (haversine_km((14.5995, 120.9842), (10.3157, 123.8854)) * 10.0).round() / 10.0
        );
    }

    #[test]
    fn default_journey_starts_as_an_empty_template() {
        let journey: Journey = serde_json::from_str(&default_journey_json()).unwrap();

        assert_eq!(journey.title, "My Journey");
        assert_eq!(journey.traveler, "Traveler");
        assert!(journey.stops.is_empty());
        assert_eq!(journey.stats().total_stops, 0);
    }

    #[test]
    fn share_token_round_trip() {
        let mut j = Journey::new("Silk Road", "Maya");
        j.add_stop(
            "Samarkand".into(),
            PlaceKind::City,
            "Uzbekistan".into(),
            "2026-09-10".into(),
            "Registan square".into(),
            Some(39.6542),
            Some(66.9597),
        );
        let token = j.encode_share().unwrap();
        let decoded = Journey::decode_share(&token).unwrap();
        assert_eq!(j, decoded);
    }

    #[test]
    fn updates_stop_coordinates() {
        let mut j = Journey::new("Atlas", "Kai");
        let id = j.add_stop(
            "Chefchaouen".into(),
            PlaceKind::Town,
            "Morocco".into(),
            "2026-05-03".into(),
            "".into(),
            None,
            None,
        );
        assert!(j.update_stop_coords(id, Some(35.1688), Some(-5.2636)));
        assert_eq!(j.stops[0].lat, Some(35.1688));
        assert_eq!(j.stops[0].lon, Some(-5.2636));
        assert!(!j.update_stop_coords(999, Some(0.0), Some(0.0)));
    }

    #[test]
    fn updates_travel_mode_and_validates_google_photos() {
        let mut j = Journey::new("Transit", "Rio");
        let id = j.add_stop(
            "Tokyo".into(),
            PlaceKind::City,
            "Japan".into(),
            "2026-07-01".into(),
            "".into(),
            Some(35.6762),
            Some(139.6503),
        );
        assert!(j.update_stop_travel(id, Some(TravelMode::Train)));
        assert_eq!(j.stops[0].travel_mode, Some(TravelMode::Train));

        assert!(j
            .add_stop_photo(id, "https://lh3.googleusercontent.com/pw/AP1GczTest=w1200")
            .is_ok());
        assert!(j
            .add_stop_photo(id, "https://photos.google.com/share/AF1QipTest")
            .is_ok());
        assert!(j
            .add_stop_photo(id, "https://photos.app.goo.gl/abcd1234")
            .is_ok());
        assert!(j
            .add_stop_photo(id, "https://example.com/photo.jpg")
            .is_err());
        assert!(j
            .add_stop_photo(id, "http://photos.google.com/share/insecure")
            .is_err());
        assert_eq!(j.stops[0].photo_urls.len(), 3);
        assert!(j.remove_stop_photo(id, 1));
        assert_eq!(j.stops[0].photo_urls.len(), 2);
    }
}
