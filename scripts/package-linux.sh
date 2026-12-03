#!/usr/bin/env bash

set -euo pipefail

arch="${1:?usage: package-linux.sh <x86_64|aarch64> [version]}"
version="${2:-}"
if [[ -z "$version" ]]; then
  version="$(node -p "require('./amelia.json').brands.release.release.displayVersion")"
fi
dist_dir="${DIST_DIR:-$PWD/dist}"
app_name="midori"
app_id="org.astian.midori_browser"

case "$arch" in
  x86_64)
    deb_arch="amd64"
    rpm_arch="x86_64"
    archive_pattern='midori-*.linux-x86_64.tar.xz'
    ;;
  aarch64)
    deb_arch="arm64"
    rpm_arch="aarch64"
    archive_pattern='midori-*.linux-aarch64.tar.xz'
    ;;
  *)
    echo "Unsupported Linux architecture: $arch" >&2
    exit 2
    ;;
esac

archive="$(find "$dist_dir" -maxdepth 1 -type f -name "$archive_pattern" -print -quit)"
if [[ -z "$archive" ]]; then
  echo "Linux archive not found for $arch in $dist_dir" >&2
  exit 1
fi

work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
package_root="$work_dir/package-root"
payload_dir="$work_dir/payload"

mkdir -p "$payload_dir"
tar -xJf "$archive" -C "$payload_dir"

payload_app="$(find "$payload_dir" -mindepth 1 -maxdepth 1 -type d -print -quit)"
if [[ -z "$payload_app" || ! -x "$payload_app/midori" ]]; then
  echo "The archive does not contain an executable Midori application" >&2
  exit 1
fi

install -d "$package_root/usr/lib/$app_name" \
  "$package_root/usr/bin" \
  "$package_root/usr/share/applications" \
  "$package_root/usr/share/icons/hicolor/512x512/apps" \
  "$package_root/usr/share/doc/$app_name"
cp -a "$payload_app/." "$package_root/usr/lib/$app_name/"
ln -s ../lib/$app_name/midori "$package_root/usr/bin/midori"
install -m 0644 LICENSE "$package_root/usr/share/doc/$app_name/copyright"
install -m 0755 src/browser/installer/linux/midori-cpu-setup.sh \
  "$package_root/usr/lib/$app_name/midori-cpu-setup"
install -m 0644 src/browser/installer/linux/midori-cpu-setup.txt \
  "$package_root/usr/share/doc/$app_name/cpu-setup.txt"
install -m 0644 configs/branding/release/logo512.png \
  "$package_root/usr/share/icons/hicolor/512x512/apps/$app_id.png"
install -d "$package_root/usr/lib/systemd/user"
cp -a configs/systemd/user/. "$package_root/usr/lib/systemd/user/"

cat > "$package_root/usr/share/applications/$app_id.desktop" <<EOF
[Desktop Entry]
Name=Midori Browser
Comment=A privacy-focused browser by Astian
Exec=midori %u
Icon=$app_id
Type=Application
Categories=Network;WebBrowser;
MimeType=text/html;text/xml;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;application/pdf;
StartupNotify=true
EOF

deb_root="$work_dir/deb"
mkdir -p "$deb_root/DEBIAN"
cp -a "$package_root/." "$deb_root/"
cat > "$deb_root/DEBIAN/control" <<EOF
Package: $app_name
Version: $version
Section: web
Priority: optional
Architecture: $deb_arch
Maintainer: Astian, Inc. <support@astian.org>
Depends: coreutils, diffutils, libc-bin, libasound2, libdbus-glib-1-2, libgtk-3-0, libnss3, libpulse0, libxt6
Description: Midori Browser
 A privacy-focused web browser by Astian.
EOF
dpkg-deb --root-owner-group --build "$deb_root" \
  "$dist_dir/${app_name}-${version}-linux-${arch}.deb"
deb_file="$dist_dir/${app_name}-${version}-linux-${arch}.deb"
actual_deb_arch="$(dpkg-deb --field "$deb_file" Architecture)"
if [[ "$actual_deb_arch" != "$deb_arch" ]]; then
  echo "Unexpected Debian architecture: $actual_deb_arch (expected $deb_arch)" >&2
  exit 1
fi

rpm_topdir="$work_dir/rpmbuild"
mkdir -p "$rpm_topdir"/{BUILD,BUILDROOT,RPMS,SOURCES,SPECS,SRPMS}
source_dir="$work_dir/${app_name}-${version}"
cp -a "$package_root" "$source_dir"
tar -C "$work_dir" -czf "$rpm_topdir/SOURCES/${app_name}-${version}.tar.gz" \
  "${app_name}-${version}"
cat > "$rpm_topdir/SPECS/$app_name.spec" <<EOF
Name:           $app_name
Version:        $version
Release:        2%{?dist}
Summary:        Midori Browser
License:        MPL-2.0
URL:            https://astian.org/category/midori-browser/
Source0:        %{name}-%{version}.tar.gz
BuildArch:      $rpm_arch
Requires:       coreutils, diffutils, /usr/bin/getent, gtk3, nss, pulseaudio-libs
Provides:       midori-browser = %{version}-%{release}
Obsoletes:      midori-browser < %{version}-%{release}

%description
Midori is a privacy-focused web browser by Astian.

%prep
%setup -q

%install
rm -rf %{buildroot}
cp -a . %{buildroot}

%files
/usr/bin/$app_name
/usr/lib/$app_name
/usr/lib/systemd/user/app-*org.astian.midori_browser*.d
/usr/share/applications/$app_id.desktop
/usr/share/doc/$app_name
/usr/share/icons/hicolor/512x512/apps/$app_id.png
EOF
rpm_args=(--define "_topdir $rpm_topdir" --target "$rpm_arch")
if [[ "$arch" == "aarch64" ]]; then
  rpm_config_dir="$(rpm --eval '%{_rpmconfigdir}')"
  rpmrc="$work_dir/cross-build.rpmrc"
  printf 'buildarch_compat: %s: %s aarch64 noarch\n' \
    "$(uname -m)" "$(uname -m)" > "$rpmrc"
  rpm_args=(--rcfile "$rpm_config_dir/rpmrc:$rpmrc" "${rpm_args[@]}")
fi
rpmbuild "${rpm_args[@]}" -bb "$rpm_topdir/SPECS/$app_name.spec"

built_rpm="$(find "$rpm_topdir/RPMS" -type f -name "$app_name-$version-*.$rpm_arch.rpm" -print -quit)"
if [[ -z "$built_rpm" ]]; then
  echo "RPM package was not generated for $arch" >&2
  exit 1
fi
actual_rpm_name="$(rpm -qp --queryformat '%{NAME}' "$built_rpm")"
if [[ "$actual_rpm_name" != "$app_name" ]]; then
  echo "Unexpected RPM package name: $actual_rpm_name (expected $app_name)" >&2
  exit 1
fi
actual_rpm_arch="$(rpm -qp --queryformat '%{ARCH}' "$built_rpm")"
if [[ "$actual_rpm_arch" != "$rpm_arch" ]]; then
  echo "Unexpected RPM architecture: $actual_rpm_arch (expected $rpm_arch)" >&2
  exit 1
fi
cp "$built_rpm" "$dist_dir/${app_name}-${version}-linux-${arch}.rpm"

echo "Created $dist_dir/${app_name}-${version}-linux-${arch}.deb"
echo "Created $dist_dir/${app_name}-${version}-linux-${arch}.rpm"
