//! Builders shared by unit tests.

use crate::model::{Message, Moment, Slot, Timezone, Window};

pub fn moment(id: &str) -> Moment {
    Moment {
        id: id.to_owned(),
        weight: None,
        slot: Slot::Home,
        window: Window {
            from: "2027-01-01T00:00:00Z".to_owned(),
            to: Some("2027-01-08T00:00:00Z".to_owned()),
            timezone: Timezone::Utc,
        },
        audience: None,
        message: Message {
            title: "Hello".to_owned(),
            body: None,
        },
        cta: None,
        effect: None,
        ornament: None,
    }
}

pub fn local_window(from: &str, to: Option<&str>) -> Window {
    Window {
        from: from.to_owned(),
        to: to.map(str::to_owned),
        timezone: Timezone::Local,
    }
}
