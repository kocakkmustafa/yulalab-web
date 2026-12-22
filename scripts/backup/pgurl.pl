#!/usr/bin/env perl
# Parses a postgres URL (from env PGURL_IN, never from argv) and prints
# `export NAME='value'` lines for libpq environment variables, so the URL (which may carry a
# password) never appears in a process argument list. Fails closed: anything not understood is refused.
# PGURL_MODE=local : target must be literally localhost / 127.0.0.1 / [::1]; no query string at all;
#                    database name must be yula_restore_drill_[A-Za-z0-9_]+.
# PGURL_MODE=any   : query allowed only for sslmode=<known value>, connect_timeout=<digits> and
#                    sslrootcert=system or =</absolute/path>, the last one only next to a sslmode that checks.
# Error text never contains the URL. Exit 2 on refusal.
use strict;
use warnings;

sub refuse { print STDERR "pgurl: $_[0]\n"; exit 2; }
sub dec {
  my ($s) = @_;
  $s =~ s/%([0-9A-Fa-f]{2})/chr(hex($1))/ge;
  refuse("control character in URL") if $s =~ /[\x00-\x1f\x7f]/;
  return $s;
}
sub shq { my ($s) = @_; $s =~ s/'/'\\''/g; return "'$s'"; }

my $url  = $ENV{PGURL_IN}   // "";
my $mode = $ENV{PGURL_MODE} // "";
refuse("mode must be local or any") unless $mode eq "local" || $mode eq "any";
refuse("URL is empty") if $url eq "";
refuse("URL contains a control character") if $url =~ /[\x00-\x1f\x7f\s]/;
refuse("URL contains a fragment") if $url =~ /#/;
refuse("URL has a query string where none is allowed") if $mode eq "local" && $url =~ /\?/;

my $re = qr{^postgres(?:ql)?://(?:([^:@/?\#]*)(?::([^@/?\#]*))?@)?(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9._-]+)(?::([0-9]{1,5}))?/([^/?\#]+)(?:\?(.*))?$}i;
$url =~ $re or refuse("not a postgres URL with explicit host and database");
my ($user, $pass, $host, $port, $db, $query) = ($1, $2, $3, $4, $5, $6);

$host = lc $host;
refuse("empty host") if $host eq "";
if ($mode eq "local") {
  refuse("host must be exactly localhost, 127.0.0.1 or [::1]") unless $host =~ /^(localhost|127\.0\.0\.1|\[::1\])$/;
}
$db = dec($db);
if ($mode eq "local") {
  refuse("database name must match yula_restore_drill_[A-Za-z0-9_]+") unless $db =~ /^yula_restore_drill_[A-Za-z0-9_]+$/;
}

my @out;
my $pinned = $host eq "localhost" || $host eq "127.0.0.1" ? "127.0.0.1" : undef;
my $h = $host; $h =~ s/^\[(.*)\]$/$1/;
push @out, "PGHOST=" . shq($h);
push @out, "PGHOSTADDR=" . shq($pinned) if defined $pinned;
push @out, "PGPORT=" . shq($port) if defined $port && $port ne "";
push @out, "PGUSER=" . shq(dec($user)) if defined $user && $user ne "";
push @out, "PGPASSWORD=" . shq(dec($pass)) if defined $pass && $pass ne "";
push @out, "PGDATABASE=" . shq($db);

if (defined $query && $query ne "") {
  my (%seen, $sslmode, $rootcert);
  for my $pair (split /&/, $query) {
    my ($k, $v) = split /=/, $pair, 2;
    refuse("malformed query parameter") unless defined $k && defined $v;
    refuse("percent-coded or unknown query parameter name") unless $k =~ /^(sslmode|connect_timeout|sslrootcert)$/;
    refuse("repeated query parameter") if $seen{$k}++;
    if ($k eq "sslmode") {
      refuse("unknown sslmode") unless $v =~ /^(disable|allow|prefer|require|verify-ca|verify-full)$/;
      $sslmode = $v;
      push @out, "PGSSLMODE=" . shq($v);
    } elsif ($k eq "sslrootcert") {
      refuse("sslrootcert must be system or a plain absolute path") unless $v =~ m{^(system|/[A-Za-z0-9._/-]+)$};
      $rootcert = $v;
      push @out, "PGSSLROOTCERT=" . shq($v);
    } else {
      refuse("connect_timeout must be digits") unless $v =~ /^[0-9]{1,3}$/;
      push @out, "PGCONNECT_TIMEOUT=" . shq($v);
    }
  }
  # A list of certificates that nobody checks against would look safe and not be it.
  my $checks = defined $sslmode && ($sslmode eq "verify-full" || ($sslmode eq "verify-ca" && ($rootcert // "") ne "system"));
  refuse("sslrootcert needs sslmode=verify-full in the URL (or verify-ca with a path)") if defined $rootcert && !$checks;
}
print map { "export $_\n" } @out;
