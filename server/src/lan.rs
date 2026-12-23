//! This machine's address on the local network.
//!
//! A link to `localhost` only works on the computer that made it, so the banner and the
//! room API offer the address other devices on the same network can reach.

use std::net::{IpAddr, Ipv4Addr, UdpSocket};

/// The IPv4 address this machine would use to reach the outside, if it has one.
///
/// Found without listing network interfaces, which would take a dependency or unsafe
/// code: a UDP socket is "connected" to an outside address, which sends nothing at all and
/// only makes the operating system choose a route, and the socket's own address is then
/// the address on that route. The target is from 192.0.2.0/24, a range reserved for
/// documentation that belongs to nobody.
///
/// Node lists every interface and takes the first that is not internal. On a machine with
/// one network the two agree. With several, this picks the one that leads out, which is
/// the one a guest's phone is most likely to share.
pub fn lan_address() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(address) if !address.is_loopback() && !address.is_unspecified() => Some(address),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_offers_an_address_that_only_works_here() {
        // A machine without a network has none, and that is a fine answer too.
        if let Some(address) = lan_address() {
            assert!(!address.is_loopback() && !address.is_unspecified());
        }
    }
}
